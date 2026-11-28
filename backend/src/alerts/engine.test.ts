import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Candle } from "../binance/rest.js";
import type { StreamMessage } from "../binance/stream.js";
import { openDatabase, type DatabaseSync } from "../db/index.js";
import { usersRepo } from "../db/repos/users.js";
import type { Notifier } from "./delivery/index.js";
import { AlertEngine, renderMessage } from "./engine.js";
import { alertsRepo, type AlertsRepo } from "./repo.js";
import { alertInputSchema } from "./schema.js";

let db: DatabaseSync;
let repo: AlertsRepo;
let userId: string;
let listeners: Map<string, (m: StreamMessage) => void>;
let deliver: ReturnType<typeof vi.fn>;
let engine: AlertEngine;
let now: number;

const candle = (time: number, close: number): Candle => ({ time, open: close, high: close, low: close, close, volume: 1 });
const history = Array.from({ length: 10 }, (_, i) => candle(i * 60, 90 + i * 0.1));

const tick = (stream: string, time: number, close: number, closed = false) =>
  listeners.get(stream)!({ type: "kline", stream, symbol: "BTCUSDT", interval: "1m", candle: candle(time, close), closed });

const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  db = openDatabase(":memory:");
  repo = alertsRepo(db);
  userId = usersRepo(db).create({ email: "a@example.com", displayName: "A" }).id;
  listeners = new Map();
  deliver = vi.fn(async () => ({ push: { ok: true, attempts: 1 } }));
  now = 1_000_000_000;
  engine = new AlertEngine({
    repo,
    notifier: { deliver } as unknown as Notifier,
    subscribe: (stream, fn) => {
      listeners.set(stream, fn);
      return () => listeners.delete(stream);
    },
    loadHistory: async () => history.map((c) => ({ ...c })),
    streamName: (s, i) => `${s.toLowerCase()}@kline_${i}`,
    now: () => now,
    log: { warn: () => {}, error: () => {} },
  });
});

afterEach(() => {
  engine.stop();
  db.close();
});

const create = (over: object) =>
  repo.create(
    userId,
    alertInputSchema.parse({ symbol: "BTCUSDT", interval: "1m", conditions: [{ kind: "price", op: "crosses_above", value: 100 }], ...over }),
  );

describe("AlertEngine", () => {
  it("subscribes only while an alert needs the stream", async () => {
    const a = create({});
    engine.start();
    expect([...listeners.keys()]).toEqual(["btcusdt@kline_1m"]);
    engine.remove(a.id);
    expect(listeners.size).toBe(0);
    expect(engine.streamCount).toBe(0);
  });

  it("fires a once alert on the crossing tick, logs it and deactivates it", async () => {
    const a = create({ name: "Breakout" });
    engine.start();
    await flush();
    tick("btcusdt@kline_1m", 600, 99);
    expect(deliver).not.toHaveBeenCalled();
    tick("btcusdt@kline_1m", 600, 100.5);
    await flush();
    expect(deliver).toHaveBeenCalledTimes(1);
    expect(deliver.mock.calls[0][0]).toMatchObject({ alert: { id: a.id }, price: 100.5 });

    const stored = repo.get(a.id)!;
    expect(stored).toMatchObject({ active: false, triggerCount: 1, lastTriggeredAt: now, lastBarTime: 600 });
    const [event] = repo.events(userId, 10);
    expect(event).toMatchObject({ alertId: a.id, alertName: "Breakout", price: 100.5, deliveries: { push: { ok: true } } });
    expect(event.message).toContain("crossed above 100");

    expect(listeners.size).toBe(0); // the fired alert released its stream
  });

  it("evaluates close alerts only on closed bars", async () => {
    create({ evaluateOn: "close", triggerMode: "every_bar", conditions: [{ kind: "price", op: "above", value: 100 }] });
    engine.start();
    await flush();
    tick("btcusdt@kline_1m", 600, 101);
    expect(deliver).not.toHaveBeenCalled();
    tick("btcusdt@kline_1m", 600, 101, true);
    expect(deliver).toHaveBeenCalledTimes(1);
    now += 60_000;
    tick("btcusdt@kline_1m", 660, 102, true);
    expect(deliver).toHaveBeenCalledTimes(2);
  });

  it("every_time re-fires only after the condition resets", async () => {
    create({ triggerMode: "every_time", conditions: [{ kind: "price", op: "above", value: 100 }] });
    engine.start();
    await flush();
    tick("btcusdt@kline_1m", 600, 101);
    now += 10_000;
    tick("btcusdt@kline_1m", 600, 102);
    expect(deliver).toHaveBeenCalledTimes(1);
    tick("btcusdt@kline_1m", 600, 99);
    now += 10_000;
    tick("btcusdt@kline_1m", 600, 101);
    expect(deliver).toHaveBeenCalledTimes(2);
  });

  it("renders message templates", async () => {
    create({ message: "{{symbol}} hit {{price}} on {{interval}}" });
    engine.start();
    await flush();
    tick("btcusdt@kline_1m", 600, 99);
    tick("btcusdt@kline_1m", 600, 101);
    expect(deliver.mock.calls[0][0].message).toBe("BTCUSDT hit 101 on 1m");
  });

  it("renders single-brace message tokens on a live firing", async () => {
    create({ message: "{symbol} hit {price} on {interval}" });
    engine.start();
    await flush();
    tick("btcusdt@kline_1m", 600, 99);
    tick("btcusdt@kline_1m", 600, 101);
    expect(deliver.mock.calls[0][0].message).toBe("BTCUSDT hit 101 on 1m");
  });

  it("deactivates expired alerts instead of firing", async () => {
    const a = create({ expiresAt: now + 1000 });
    engine.start();
    await flush();
    now += 2000;
    tick("btcusdt@kline_1m", 600, 101);
    expect(deliver).not.toHaveBeenCalled();
    expect(repo.get(a.id)!.active).toBe(false);
    expect(listeners.size).toBe(0);
  });

  it("stops evaluating and releases the stream when the alert's owner is deleted under it", async () => {
    create({});
    engine.start();
    await flush();
    db.prepare("DELETE FROM users WHERE id = ?").run(userId);
    tick("btcusdt@kline_1m", 600, 99);
    tick("btcusdt@kline_1m", 600, 100.5);
    await flush();
    expect(deliver).not.toHaveBeenCalled();
    expect(listeners.size).toBe(0);
    expect(engine.streamCount).toBe(0);
  });

  it("refresh picks up edits and re-arms", async () => {
    const a = create({ conditions: [{ kind: "price", op: "above", value: 1000 }] });
    engine.start();
    await flush();
    tick("btcusdt@kline_1m", 600, 101);
    expect(deliver).not.toHaveBeenCalled();
    repo.update(userId, a.id, alertInputSchema.parse({ symbol: "BTCUSDT", interval: "1m", conditions: [{ kind: "price", op: "above", value: 100 }] }), true);
    engine.refresh(a.id);
    await flush();
    tick("btcusdt@kline_1m", 600, 101);
    expect(deliver).toHaveBeenCalledTimes(1);
  });
});

describe("renderMessage", () => {
  const alert = { symbol: "ETHUSDT", interval: "4h" as const, message: null as string | null };
  const ev = { price: 3210.5, readings: ["Price 3,210.5 crossed above 3,200"] };
  const firedAt = Date.UTC(2026, 10, 22, 9, 5);

  it("fills {symbol} {price} {interval} {time}", () => {
    expect(renderMessage({ ...alert, message: "{symbol} at {price} on {interval} · {time}" }, ev, firedAt)).toBe(
      "ETHUSDT at 3,210.5 on 4h · 2026-11-22 09:05 UTC",
    );
  });

  it("tolerates spaces inside the braces", () => {
    expect(renderMessage({ ...alert, message: "{ symbol } { price }" }, ev, firedAt)).toBe("ETHUSDT 3,210.5");
  });

  it("still accepts the legacy double-brace form", () => {
    expect(renderMessage({ ...alert, message: "{{symbol}} {{ price }} {{interval}} {{time}}" }, ev, firedAt)).toBe(
      "ETHUSDT 3,210.5 4h 2026-11-22 09:05 UTC",
    );
  });

  it("leaves unknown tokens alone", () => {
    expect(renderMessage({ ...alert, message: "{volume} {{foo}}" }, ev, firedAt)).toBe("{volume} {{foo}}");
  });

  it("fills {name}", () => {
    expect(renderMessage({ ...alert, name: "ETH breakout", message: "{name}: {symbol}" }, ev, firedAt)).toBe("ETH breakout: ETHUSDT");
  });

  it("keeps a JSON message valid: plain price, no grouping", () => {
    const json = '{"symbol":"{symbol}","price":{price},"at":"{time}"}';
    const out = renderMessage({ ...alert, message: json }, ev, firedAt);
    expect(JSON.parse(out)).toEqual({ symbol: "ETHUSDT", price: 3210.5, at: "2026-11-22 09:05 UTC" });
    // Text that only starts with a token is not JSON, so it keeps the readable price.
    expect(renderMessage({ ...alert, message: "{price} reached" }, { ...ev, price: 64250.5 }, firedAt)).toBe("64,250.5 reached");
  });

  it("sends the readings when there is no custom message", () => {
    expect(renderMessage(alert, ev, firedAt)).toBe("ETHUSDT 4h: Price 3,210.5 crossed above 3,200");
  });

  it("says so when the feed is not live, but never touches JSON messages (data-lic-2b)", () => {
    const delayed = { feed: "delayed" as const, delaySec: 900 };
    expect(renderMessage(alert, ev, firedAt, { feed: "live", delaySec: 0 })).toBe("ETHUSDT 4h: Price 3,210.5 crossed above 3,200");
    expect(renderMessage(alert, ev, firedAt, delayed)).toBe("ETHUSDT 4h: Price 3,210.5 crossed above 3,200 · Data delayed 15 min");
    expect(renderMessage({ ...alert, message: "{symbol} hit {price}" }, ev, firedAt, { feed: "eod", delaySec: 0 })).toBe("ETHUSDT hit 3,210.5 · End-of-day data");
    expect(renderMessage({ ...alert, message: '{"s":"{symbol}","p":{price}}' }, ev, firedAt, delayed)).toBe('{"s":"ETHUSDT","p":3210.5}');
  });
});

describe("AlertEngine gap check with market calendars (data-step-3)", () => {
  const loads: string[] = [];
  const MIN = 60;

  /** An engine whose history is `bars` and whose loads are recorded. */
  function engineWith(bars: Candle[], feed?: { feed: "delayed"; delaySec: number }) {
    engine.stop();
    loads.length = 0;
    engine = new AlertEngine({
      repo,
      notifier: { deliver } as unknown as Notifier,
      subscribe: (stream, fn) => {
        listeners.set(stream, fn);
        return () => listeners.delete(stream);
      },
      loadHistory: async (symbol, interval) => {
        loads.push(`${symbol} ${interval}`);
        return bars.map((c) => ({ ...c }));
      },
      streamName: (s, i) => `${s.toLowerCase()}@kline_${i}`,
      feedOf: feed ? () => feed : undefined,
      now: () => now,
      log: { warn: () => {}, error: () => {} },
    });
    return engine;
  }

  it("refetches history when a 24/7 feed skips bars", async () => {
    create({});
    engineWith(history).start();
    await flush();
    expect(loads).toEqual(["BTCUSDT 1m"]);
    tick("btcusdt@kline_1m", 600, 99); // the next bar: fine
    await flush();
    expect(loads).toHaveLength(1);
    tick("btcusdt@kline_1m", 600 + 3 * MIN, 99); // two bars missing
    await flush();
    expect(loads).toHaveLength(2);
  });

  it("does not take a weekend or a holiday on a session market for a gap", async () => {
    // Stored directly: the alert schema accepts only our live crypto pairs today, but the engine must
    // already handle session markets correctly for when an NSE feed is licensed.
    const input = alertInputSchema.parse({ symbol: "BTCUSDT", interval: "15m", conditions: [{ kind: "price", op: "crosses_above", value: 100 }] });
    repo.create(userId, { ...input, symbol: "NSE:INFY" });
    const friLast = Date.UTC(2026, 10, 20, 9, 45) / 1000; // Fri 15:15 IST, the session's last 15m bar
    const bars = Array.from({ length: 10 }, (_, i) => candle(friLast - (9 - i) * 15 * MIN, 90));
    engineWith(bars, { feed: "delayed", delaySec: 900 }).start();
    await flush();
    expect(loads).toEqual(["NSE:INFY 15m"]);
    const monOpen = Date.UTC(2026, 10, 23, 3, 45) / 1000;
    listeners.get("nse:infy@kline_15m")!({ type: "kline", stream: "nse:infy@kline_15m", symbol: "NSE:INFY", interval: "15m", candle: candle(monOpen, 99), closed: false });
    await flush();
    expect(loads).toHaveLength(1);
    // Monday's 09:45 bar arrives after 09:15 with 09:30 missing: that is a real gap.
    listeners.get("nse:infy@kline_15m")!({ type: "kline", stream: "nse:infy@kline_15m", symbol: "NSE:INFY", interval: "15m", candle: candle(monOpen + 30 * MIN, 99), closed: false });
    await flush();
    expect(loads).toHaveLength(2);
  });

  it("puts the feed note in the copy it delivers", async () => {
    create({});
    engineWith(history, { feed: "delayed", delaySec: 900 }).start();
    await flush();
    tick("btcusdt@kline_1m", 600, 99);
    tick("btcusdt@kline_1m", 600, 100.5);
    await flush();
    expect(deliver.mock.calls[0][0].message).toMatch(/ · Data delayed 15 min$/);
  });
});

describe("AlertEngine history failures", () => {
  afterEach(() => vi.useRealTimers());

  const engineWithLoader = (loadHistory: () => Promise<Candle[]>) => {
    engine = new AlertEngine({
      repo,
      notifier: { deliver } as unknown as Notifier,
      subscribe: (stream, fn) => {
        listeners.set(stream, fn);
        return () => listeners.delete(stream);
      },
      loadHistory,
      streamName: (s, i) => `${s.toLowerCase()}@kline_${i}`,
      now: () => now,
      log: { warn: () => {}, error: () => {} },
    });
    return engine;
  };

  it("does not arm a retry for a stream removed while its history load was in flight", async () => {
    vi.useFakeTimers();
    let reject: (e: Error) => void = () => {};
    const loadHistory = vi.fn(() => new Promise<Candle[]>((_, rej) => { reject = rej; }));
    engineWithLoader(loadHistory);
    const a = create({});
    engine.start();
    engine.remove(a.id);
    reject(new Error("x"));
    await vi.advanceTimersByTimeAsync(31_000);
    expect(loadHistory).toHaveBeenCalledTimes(1);
  });

  it("marks the alert paused while history fails and clears it when a retry succeeds", async () => {
    vi.useFakeTimers();
    const loadHistory = vi.fn().mockRejectedValueOnce(new Error("x")).mockResolvedValue(history.map((c) => ({ ...c })));
    engineWithLoader(loadHistory);
    const a = create({});
    engine.start();
    await vi.advanceTimersByTimeAsync(1);
    expect(loadHistory).toHaveBeenCalledTimes(1);
    expect(engine.isPaused(a.id)).toBe(true);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(loadHistory).toHaveBeenCalledTimes(2);
    expect(engine.isPaused(a.id)).toBe(false);
    expect(engine.isPaused("unknown-id")).toBe(false);
  });
});
