import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const backendDir = fileURLToPath(new URL("../..", import.meta.url));

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const s = createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address() as { port: number };
      s.close(() => resolve(port));
    });
  });

interface Running {
  child: ChildProcess;
  out: () => string;
  ready: Promise<void>;
  exit: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
}

/** A real server on an isolated data dir. DHAN_* are blank unless `dhan` is set (fake values: no login is ever made). */
async function startServer(dataDir: string, o: { dhan?: boolean; db?: string } = {}): Promise<Running> {
  const port = await freePort();
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    PORT: String(port),
    DATA_DIR: dataDir,
    ...(o.db ? { DB_PATH: o.db } : {}),
    JWT_SECRET: "test-secret-test-secret-test-secret-test",
    DHAN_CLIENT_ID: o.dhan ? "1100000001" : "",
    DHAN_PIN: o.dhan ? "123456" : "",
    DHAN_TOTP_SECRET: o.dhan ? "JBSWY3DPEHPK3PXP" : "",
    DHAN_API_KEY: "",
    DHAN_API_SECRET: "",
    DHAN_OWNER_EMAILS: "",
    DHAN_PUBLIC_FEED_LICENSED: "",
    MAIL_PROVIDER: "off",
    ENABLE_NONCOMMERCIAL_VENUES: "",
  };
  const child = spawn(process.execPath, ["--import", "tsx", "src/index.ts"], { cwd: backendDir, env, stdio: ["ignore", "pipe", "pipe"] });
  let buf = "";
  child.stdout!.on("data", (d) => (buf += d));
  child.stderr!.on("data", (d) => (buf += d));
  const exit = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((r) => child.once("exit", (code, signal) => r({ code, signal })));
  const ready = new Promise<void>((resolve, reject) => {
    const t = setInterval(() => {
      if (buf.includes("[api] database")) {
        clearInterval(t);
        resolve();
      }
    }, 50);
    void exit.then(() => {
      clearInterval(t);
      reject(new Error(`server exited before it was ready:\n${buf}`));
    });
  });
  return { child, out: () => buf, ready, exit };
}

describe("server process (SIGTERM, Dhan lock)", () => {
  let dir: string;
  const running: Running[] = [];
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "depthwise-shutdown-"));
  });
  afterEach(() => {
    for (const r of running.splice(0)) r.child.kill("SIGKILL");
    rmSync(dir, { recursive: true, force: true });
  });

  it("SIGTERM drains and exits 0 with no Dhan login in the environment", async () => {
    const s = await startServer(dir);
    running.push(s);
    await s.ready;
    expect(s.out()).toContain("dhan owner login: off");
    expect(existsSync(path.join(dir, "dhan.lock"))).toBe(false);
    s.child.kill("SIGTERM");
    const r = await s.exit;
    expect(r).toEqual({ code: 0, signal: null });
    expect(s.out()).toContain("SIGTERM: shutting down");
  }, 30_000);

  it("holds the Dhan lock while running, keeps a second process off it, and releases it on SIGTERM", async () => {
    const first = await startServer(dir, { dhan: true });
    running.push(first);
    await first.ready;
    expect(first.out()).toMatch(/dhan owner login: held by this process/);
    const lock = JSON.parse(readFileSync(path.join(dir, "dhan.lock"), "utf8")) as { pid: number };
    expect(lock.pid).toBe(first.child.pid);

    const second = await startServer(dir, { dhan: true, db: path.join(dir, "second.db") });
    running.push(second);
    await second.ready;
    expect(second.out()).toMatch(/dhan owner login: NOT held, owner feed disabled/);
    second.child.kill("SIGTERM");
    expect((await second.exit).code).toBe(0);
    // The second process must not have removed the first one's lock.
    expect(existsSync(path.join(dir, "dhan.lock"))).toBe(true);

    first.child.kill("SIGTERM");
    expect(await first.exit).toEqual({ code: 0, signal: null });
    expect(existsSync(path.join(dir, "dhan.lock"))).toBe(false);
  }, 60_000);
});
