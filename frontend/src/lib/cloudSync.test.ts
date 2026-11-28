import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type CloudSync = typeof import("./cloudSync");
type Storage = typeof import("./storage");

interface Item {
  value: unknown;
  version: number;
  updatedAt: number;
}

/** In-memory stand-in for /api/state with the backend's version rules. */
class FakeStateServer {
  items = new Map<string, Item>();
  puts: string[] = [];
  now = 1_000;

  seed(key: string, value: unknown, updatedAt: number) {
    this.items.set(key, { value, version: 1, updatedAt });
  }

  fetch = async (url: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
    const path = new URL(String(url)).pathname;
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
    if (path === "/api/state" && (init.method ?? "GET") === "GET") {
      return json(200, { items: Object.fromEntries(this.items) });
    }
    const key = decodeURIComponent(path.replace("/api/state/", ""));
    const { value, version } = JSON.parse(String(init.body)) as { value: unknown; version: number };
    const current = this.items.get(key);
    if ((current?.version ?? 0) !== version) return json(409, { error: "Version conflict", current: current ?? null });
    const next = { value, version: version + 1, updatedAt: ++this.now };
    this.items.set(key, next);
    this.puts.push(key);
    return json(200, { key, version: next.version, updatedAt: next.updatedAt });
  };
}

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    key: (i: number) => [...map.keys()][i] ?? null,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, String(v)),
    removeItem: (k: string) => void map.delete(k),
    clear: () => map.clear(),
  };
}

let server: FakeStateServer;
let sync: CloudSync;
let storage: Storage;

async function load() {
  vi.resetModules();
  storage = await import("./storage");
  sync = await import("./cloudSync");
}

beforeEach(async () => {
  server = new FakeStateServer();
  vi.stubGlobal("localStorage", memoryStorage());
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("fetch", vi.fn(server.fetch));
  await load();
});

afterEach(() => {
  sync.stopCloudSync();
  vi.unstubAllGlobals();
});

const signIn = async (userId = "u1") => {
  sync.startCloudSync(userId);
  await sync.flushCloudSync();
};
const local = (key: string) => JSON.parse(localStorage.getItem(key) ?? "null");

describe("cloudSync", () => {
  it("uploads existing local state on first sign-in", async () => {
    storage.saveJson("tradeview:v1", { layout: "2h" });
    storage.saveJson("unrelated", 1);
    await signIn();
    expect(server.items.get("tradeview:v1")?.value).toEqual({ layout: "2h" });
    expect(server.items.has("unrelated")).toBe(false);
    expect(sync.getSyncState().status).toBe("synced");
  });

  it("lets cloud data beat a fresh browser's defaults and announces the change", async () => {
    server.seed("tradeview:v1", { layout: "4" }, 500);
    storage.saveJson("tradeview:v1", { layout: "1" }); // first write here: age unknown
    const applied: string[][] = [];
    sync.onRemoteStateApplied((keys) => applied.push(keys));
    await signIn();
    expect(local("tradeview:v1")).toEqual({ layout: "4" });
    expect(applied).toEqual([["tradeview:v1"]]);
    expect(server.puts).toEqual([]);
  });

  it("keeps a local edit made while signed out when it is newer than the server copy", async () => {
    storage.saveJson("tradeview:drawings", { a: 1 });
    storage.saveJson("tradeview:drawings", { a: 2 }); // a real edit: timestamped now
    server.seed("tradeview:drawings", { a: "old" }, 10);
    await signIn();
    expect(server.items.get("tradeview:drawings")).toMatchObject({ value: { a: 2 }, version: 2 });
    expect(local("tradeview:drawings")).toEqual({ a: 2 });
  });

  it("pushes changes made while signed in, with the right version", async () => {
    await signIn();
    storage.saveJson("tradeview:alerts", [1]);
    await sync.flushCloudSync();
    storage.saveJson("tradeview:alerts", [1, 2]);
    await sync.flushCloudSync();
    expect(server.items.get("tradeview:alerts")).toMatchObject({ value: [1, 2], version: 2 });
  });

  it("takes the server copy on a conflict when the server is newer", async () => {
    await signIn();
    storage.saveJson("tradeview:paper", { cash: 1 });
    await sync.flushCloudSync();
    storage.saveJson("tradeview:paper", { cash: 2 });
    // Another device writes after our edit.
    server.items.set("tradeview:paper", { value: { cash: 99 }, version: 5, updatedAt: Date.now() + 60_000 });
    await sync.flushCloudSync();
    expect(local("tradeview:paper")).toEqual({ cash: 99 });
  });

  it("goes offline on network errors and keeps the change pending", async () => {
    await signIn();
    vi.mocked(fetch).mockRejectedValue(new TypeError("Failed to fetch"));
    storage.saveJson("tradeview:backtest", { len: 5 });
    await sync.flushCloudSync();
    expect(sync.getSyncState().status).toBe("offline");

    vi.mocked(fetch).mockImplementation(server.fetch);
    await sync.flushCloudSync();
    expect(server.items.get("tradeview:backtest")?.value).toEqual({ len: 5 });
  });

  it("does nothing while signed out", async () => {
    storage.saveJson("tradeview:v1", { layout: "1" });
    expect(fetch).not.toHaveBeenCalled();
    expect(sync.getSyncState().status).toBe("off");
  });
  it("announces a conflict resolved for the server before sending the next key", async () => {
    await signIn();
    storage.saveJson("tradeview:paper", { cash: 1 });
    storage.saveJson("tradeview:alerts", [1]);
    // Another device wrote paper later than this browser's (unknown-age) copy.
    server.items.set("tradeview:paper", { value: { cash: 2 }, version: 5, updatedAt: Date.now() + 60_000 });
    const putsAtAnnounce: string[][] = [];
    sync.onRemoteStateApplied((keys) => {
      expect(keys).toEqual(["tradeview:paper"]);
      putsAtAnnounce.push([...server.puts]);
    });
    await sync.flushCloudSync();
    expect(local("tradeview:paper")).toEqual({ cash: 2 });
    // Owners reload on the event; it must come before later awaits so they can't save the stale copy first.
    expect(putsAtAnnounce).toEqual([[]]);
    expect(server.puts).toEqual(["tradeview:alerts"]);
  });
});

describe("cloudSync account isolation", () => {
  const stored = (key: string) => localStorage.getItem(key);

  it("never uploads one account's local state into a different account", async () => {
    await signIn("alice");
    storage.saveJson("tradeview:watchlist", ["ALICE-SECRET"]);
    await sync.flushCloudSync();
    storage.saveJson("tradeview:watchlist", ["ALICE-SECRET", "ALICE-UNSYNCED"]); // not pushed yet
    sync.stopCloudSync(); // the session ended without a clean sign-out (expired, or offline)

    server.items.clear(); // Bob's own account is empty (the fake server holds one account's items)
    server.puts.length = 0;
    await signIn("bob");
    expect(server.puts).toEqual([]);
    expect(server.items.has("tradeview:watchlist")).toBe(false);
    expect(local("tradeview:watchlist")).toBeNull();
    expect(stored("tradeview-sync:meta")).toContain('"userId":"bob"');
  });

  it("tells views to reload when another account's local state is dropped", async () => {
    await signIn("alice");
    storage.saveJson("tradeview:watchlist", ["A"]);
    await sync.flushCloudSync();
    sync.stopCloudSync();
    const applied: string[][] = [];
    sync.onRemoteStateApplied((keys) => applied.push(keys));
    await signIn("bob");
    expect(applied).toContainEqual(["tradeview:watchlist"]);
  });

  it("keeps the same account's unsynced edits across a session that ended", async () => {
    await signIn("alice");
    storage.saveJson("tradeview:watchlist", [1]);
    await sync.flushCloudSync();
    storage.saveJson("tradeview:watchlist", [1, 2]);
    storage.saveJson("tradeview:watchlist", [1, 2, 3]);
    sync.stopCloudSync();
    await signIn("alice");
    expect(server.items.get("tradeview:watchlist")?.value).toEqual([1, 2, 3]);
  });

  it("still uploads what an anonymous visitor saved on this browser on the first ever sign-in", async () => {
    storage.saveJson("tradeview:v1", { layout: "2h" });
    await signIn("alice");
    expect(server.items.get("tradeview:v1")?.value).toEqual({ layout: "2h" });
  });

  it("clearSyncedLocalState removes synced keys, journal and meta, keeps device-only preferences, and announces it", async () => {
    await signIn("alice");
    storage.saveJson("tradeview:watchlist", [1]);
    storage.saveJson("tradeview:paper", { cash: 1 });
    await sync.flushCloudSync();
    localStorage.setItem("tradeview:theme", "dark"); // device-only, raw string
    localStorage.setItem("tradeview:strategy-lab-equity-unit", "percent");
    localStorage.setItem("other-app", "x");
    sync.stopCloudSync();
    const applied: string[][] = [];
    sync.onRemoteStateApplied((keys) => applied.push([...keys].sort()));

    sync.clearSyncedLocalState();

    expect(stored("tradeview:watchlist")).toBeNull();
    expect(stored("tradeview:paper")).toBeNull();
    expect(stored("tradeview-sync:journal")).toBeNull();
    expect(stored("tradeview-sync:meta")).toBeNull();
    expect(stored("tradeview:theme")).toBe("dark");
    expect(stored("tradeview:strategy-lab-equity-unit")).toBe("percent");
    expect(stored("other-app")).toBe("x");
    expect(applied).toEqual([["tradeview:paper", "tradeview:watchlist"]]);
  });

  it("hasUnsyncedChanges is true for an edit the server has not seen and false once pushed", async () => {
    await signIn("alice");
    expect(sync.hasUnsyncedChanges()).toBe(false);
    storage.saveJson("tradeview:watchlist", [1]);
    expect(sync.hasUnsyncedChanges()).toBe(true);
    await sync.flushCloudSync();
    expect(sync.hasUnsyncedChanges()).toBe(false);
  });
});
