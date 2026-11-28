import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { DATA_DIR, dhanOwnerCredentials, dhanOwnerEmails } from "../../config.js";
import { BrokerAccessError } from "../../exchanges/errors.js";
import { UpstreamError } from "../../exchanges/http.js";
import { Upstream } from "../../exchanges/upstream.js";
import type { Candle, TopicSource } from "../../exchanges/types.js";
import { createSecretBox, type SecretBox } from "../../security/secretBox.js";
import { feedUrl, type DhanFetch, type DhanProfile } from "./client.js";
import { asCaller } from "./caller.js";
import { createDhanFeed } from "./feed.js";
import { fetchKlines, lastSessionDate, previousClose, type DhanInterval } from "./history.js";
import { DhanInstruments, type DhanInstrument, type MasterFetch } from "./instruments.js";
import { AUTH_DISCONNECTS } from "./packets.js";
import { reportError } from "../../startup/errorReport.js";
import { dhanPublicFeedActive } from "./provider.js";
import { safeMessage } from "./redact.js";
import { DhanSession, fingerprintOf, type DhanCredential, type SessionDeps } from "./session.js";
import { PrevCloseStore } from "./prevCloseStore.js";

/**
 * Who gets which Dhan feed, and the sessions and live sockets behind them.
 *
 *   - DHAN_PUBLIC_FEED_LICENSED on (and the owner's env login complete): everyone, signed in or not,
 *     shares the owner's feed ("public"). Only with a vendor licence on record.
 *   - Otherwise a signed-in user whose verified email is in DHAN_OWNER_EMAILS uses the env login
 *     ("owner"); everyone else is refused (401 signed out, 403 broker_not_connected).
 *
 * Users cannot connect Dhan accounts of their own (owner decision, 2026-11-23; migration 047 drops
 * the table that held them). The only login is the server's.
 *
 * A session (token, budget) is per Dhan login; a live socket is per app user ("holder"), so two app
 * accounts never share an upstream even when they share a login, and the hub's per-user keys hold.
 */

export type FeedMode = "owner" | "public";

export interface ResolvedFeed {
  session: DhanSession;
  mode: FeedMode;
  /** Upstream holder: the user id, or "public" for the shared licensed feed. */
  holder: string;
  shared: boolean;
}

/** What GET /api/brokers/dhan/status answers. */
export interface DhanStatus {
  connected: boolean;
  mode: FeedMode | null;
  /** Masked ("******1234"); null in public mode for anyone but the owner. */
  clientId: string | null;
  dataPlan: string | null;
  dataValidity: string | null;
  tokenValidity: string | null;
  /** Epoch ms the current access token expires, when known. */
  tokenExpiresAt: number | null;
  publicFeed: boolean;
  /** Last problem with this feed (redacted), e.g. a failed login or an expired token. */
  error: string | null;
  errorCode: string | null;
}

export interface DhanServiceDeps {
  db?: DatabaseSync | null;
  /** KEY_ENCRYPTION_SECRET (default: from the environment). */
  encryptionSecret?: string;
  fetch?: DhanFetch;
  masterFetch?: MasterFetch;
  /** Where the instrument list is cached; null = memory only. Default DATA_DIR. */
  dataDir?: string | null;
  now?: () => number;
  paceMs?: SessionDeps["paceMs"];
  instruments?: DhanInstruments;
  /** Builds the live upstream (tests pass a fake). */
  upstream?: (protocol: ReturnType<typeof createDhanFeed>) => FeedSource;
  /** Keep the whole universe's previous closes ready in the background (default true; tests that count calls turn it off). */
  prevCloseKeeper?: boolean;
}

/** A live feed source the service can restart or stop. */
export type FeedSource = TopicSource & { restart(immediate?: boolean): void; shutdown(error: string): void };

export const maskClientId = (id: string) => (id.length <= 4 ? "****" : `${"*".repeat(Math.min(6, id.length - 4))}${id.slice(-4)}`);

const NOT_AVAILABLE = "Indian market data isn't available for this account";
const SIGN_IN = "Sign in to see Indian market data";
const PROFILE_TTL_MS = 5 * 60_000;
const MAX_ANONYMOUS_TOPICS = 20_000;
let feedCounter = 0;

export class DhanService {
  readonly instruments: DhanInstruments;
  private readonly fetch: DhanFetch;
  private readonly now: () => number;
  private readonly sessions = new Map<string, DhanSession>();
  private readonly upstreams = new Map<string, FeedSource>();
  /** Public feed topics a visitor with no session opened (see markAnonymous). */
  private readonly anonymousTopics = new Set<string>();
  private readonly profiles = new Map<string, { at: number; value: Promise<DhanProfile> }>();
  private readonly emails: ((userId: string) => { email: string; verified: boolean } | null) | null;
  private readonly box: SecretBox | null;
  private readonly dataDir: string | null;
  /** Previous closes kept in SQLite (a restart must not read them again from Dhan). */
  readonly prevCloses: PrevCloseStore;
  /** Whether ticker requests start the background sweep / backfill of previous closes. */
  readonly keepPrevCloses: boolean;

  constructor(private readonly deps: DhanServiceDeps = {}) {
    this.fetch = deps.fetch ?? (globalThis.fetch as unknown as DhanFetch);
    this.now = deps.now ?? Date.now;
    this.instruments =
      deps.instruments ?? new DhanInstruments({ fetch: deps.masterFetch, dataDir: deps.dataDir === undefined ? DATA_DIR : deps.dataDir, now: this.now });
    const db = deps.db ?? null;
    this.prevCloses = new PrevCloseStore(db, this.now);
    this.keepPrevCloses = deps.prevCloseKeeper !== false;
    const box = createSecretBox("encryptionSecret" in deps ? deps.encryptionSecret : process.env.KEY_ENCRYPTION_SECRET);
    this.box = box;
    this.dataDir = deps.dataDir === undefined ? DATA_DIR : deps.dataDir;
    if (db) {
      const stmt = db.prepare("SELECT email, email_verified_at FROM users WHERE id = ?");
      this.emails = (userId) => {
        const r = stmt.get(userId) as { email: string; email_verified_at: number | null } | undefined;
        return r ? { email: r.email.toLowerCase(), verified: r.email_verified_at !== null } : null;
      };
    } else this.emails = null;
  }

  /**
   * The owner session's state for health checks: no network call and no sign-in. Null when the owner
   * session was never created (no login yet, or no DHAN_* login in this process).
   */
  ownerSnapshot(): { tokenExpiresAt: number | null; error: boolean; lastLoginAt: number | null } | null {
    const s = this.sessions.get("owner");
    return s ? { tokenExpiresAt: s.tokenExpiresAt, error: s.error !== null, lastLoginAt: s.lastLoginAt } : null;
  }

  /** The owner login's profile (cached for 5 minutes), or null when this process has no owner login. */
  ownerProfile(): Promise<DhanProfile | null> {
    const cred = this.ownerCredential();
    return cred ? this.profile(this.sessionFor(cred)) : Promise.resolve(null);
  }

  /** Whether `userId` is the account holder of the env login (verified email in DHAN_OWNER_EMAILS). */
  isOwner(userId: string | undefined): boolean {
    if (!userId || !this.emails || !dhanOwnerCredentials()) return false;
    const u = this.emails(userId);
    // Only a proven address: anyone could register an unconfirmed account under the owner's email.
    return !!u && u.verified && dhanOwnerEmails().has(u.email);
  }

  private ownerCredential(): DhanCredential | null {
    const env = dhanOwnerCredentials();
    return env ? { key: "owner", mode: "totp", clientId: env.clientId, pin: env.pin, totpSecret: env.totpSecret } : null;
  }

  /** Where the owner's current token is kept (encrypted) across restarts, or null. */
  private ownerTokenFile() {
    return this.box && this.dataDir ? path.join(this.dataDir, "dhan-owner-token.json") : null;
  }

  /** The owner's token saved by an earlier process (Dhan issues one token per 2 minutes, so reuse it). */
  private readOwnerToken(clientId: string): { token: string; expiresAt: number } | null {
    const file = this.ownerTokenFile();
    if (!file) return null;
    try {
      const saved = JSON.parse(readFileSync(file, "utf8")) as { sealed: string; expiresAt: number };
      return { token: this.box!.open(saved.sealed, `owner|dhan|${clientId}`), expiresAt: saved.expiresAt };
    } catch {
      return null;
    }
  }

  private writeOwnerToken(clientId: string, t: { token: string; expiresAt: number }) {
    const file = this.ownerTokenFile();
    if (!file) return;
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(`${file}.tmp`, JSON.stringify({ sealed: this.box!.seal(t.token, `owner|dhan|${clientId}`), expiresAt: t.expiresAt }), { mode: 0o600 });
    renameSync(`${file}.tmp`, file);
  }

  /** The session for `cred`, reused while the login is unchanged. */
  private sessionFor(cred: DhanCredential): DhanSession {
    const have = this.sessions.get(cred.key);
    if (have && have.fingerprint === fingerprintOf(cred)) return have;
    const session = new DhanSession(cred, {
      fetch: this.fetch,
      now: this.now,
      paceMs: this.deps.paceMs,
      savedToken: this.readOwnerToken(cred.clientId),
      onToken: (t) => this.writeOwnerToken(cred.clientId, t),
      prevStore: this.prevCloses,
      // Only the first failure of a streak, and never for a user's own saved login.
      onLoginFailure: (message, failures) => {
        if (failures === 1 && cred.key === "owner") reportError("dhan_login_failed", { message });
      },
    });
    this.sessions.set(cred.key, session);
    return session;
  }

  /** The feed for a requester; throws BrokerAccessError (401 / 403) when there is none. */
  resolve(userId: string | undefined): ResolvedFeed {
    if (dhanPublicFeedActive()) return { session: this.sessionFor(this.ownerCredential()!), mode: "public", holder: "public", shared: true };
    if (!userId) throw new BrokerAccessError("auth_required", SIGN_IN);
    if (this.isOwner(userId)) return { session: this.sessionFor(this.ownerCredential()!), mode: "owner", holder: userId, shared: false };
    throw new BrokerAccessError("broker_not_connected", NOT_AVAILABLE);
  }

  /** A listed instrument, or UpstreamError 400. */
  async instrument(symbol: string): Promise<DhanInstrument> {
    const inst = await this.instruments.get(symbol);
    if (!inst) throw new UpstreamError("Dhan", 400, `DHAN:${symbol} is not listed`);
    return inst;
  }

  /**
   * Notes that a visitor with no session asked for `topic` on the shared (public) feed, so the seeds
   * that follow (a kline's last bar, a ticker's previous close) are charged to the anonymous share.
   * Sticky until the topic is released; bounded, the oldest note goes first.
   */
  markAnonymous(topic: string) {
    if (this.anonymousTopics.has(topic)) return;
    if (this.anonymousTopics.size >= MAX_ANONYMOUS_TOPICS) this.anonymousTopics.delete(this.anonymousTopics.values().next().value!);
    this.anonymousTopics.add(topic);
  }

  /** Runs a seed as the visitor who opened `topic` on the public feed (anonymous), else as the server. */
  private onBehalfOf<T>(holder: string, topic: string, fn: () => T): T {
    return holder === "public" && this.anonymousTopics.has(topic) ? asCaller("anonymous", fn) : fn();
  }

  /** The live socket of a feed's holder (created on first use; reconnects with the holder's current login). */
  upstreamFor(feed: ResolvedFeed): FeedSource {
    const have = this.upstreams.get(feed.holder);
    if (have) return have;
    const holder = feed.holder;
    const current = () => this.resolve(holder === "public" ? undefined : holder);
    let source: FeedSource | null = null;
    const protocol = createDhanFeed({
      name: `Dhan feed ${++feedCounter}`,
      endpoint: async () => {
        const f = current();
        try {
          return feedUrl(await f.session.token(), f.session.cred.clientId);
        } catch (err) {
          // The upstream shows this in its status: never a secret.
          throw new Error(safeMessage(err, f.session.secrets()));
        }
      },
      bySymbol: (s) => this.instruments.peekSymbol(s),
      bySecurity: (seg, id) => this.instruments.peek(seg, id),
      // A seed is the work of whoever opened the topic: a visitor with no session spends the anonymous
      // share of the shared login's budgets, not the server's own allowance (see markAnonymous).
      seed: async (inst, interval: DhanInterval, topic): Promise<Candle | null> => {
        const bars = await this.onBehalfOf(holder, topic, () => fetchKlines(current().session, inst, interval, { limit: 2 }, this.now()));
        return bars.at(-1) ?? null;
      },
      prevClose: (inst, topic) => this.onBehalfOf(holder, topic, () => previousClose(current().session, inst, lastSessionDate(inst, this.now()), this.now())),
      released: (topic) => this.anonymousTopics.delete(topic),
      onDisconnect: (reason) => {
        // 807 token expired / 808-809 invalid: drop the token, so the reconnect signs in again.
        if (AUTH_DISCONNECTS.has(reason)) {
          try {
            current().session.invalidate();
          } catch {
            // The holder has no feed any more; the reconnect will say so.
          }
        }
        console.warn(`[dhan] feed closed by Dhan (code ${reason})`);
        source?.restart(false);
      },
      now: this.now,
    });
    source = this.deps.upstream ? this.deps.upstream(protocol) : new Upstream(protocol);
    this.upstreams.set(holder, source);
    return source;
  }

  /** The profile of a feed's login, cached for a few minutes. */
  private profile(session: DhanSession): Promise<DhanProfile> {
    const hit = this.profiles.get(session.fingerprint);
    if (hit && this.now() - hit.at < PROFILE_TTL_MS) return hit.value;
    const value = session.profile();
    this.profiles.set(session.fingerprint, { at: this.now(), value });
    value.catch(() => this.profiles.delete(session.fingerprint));
    return value;
  }

  async status(userId: string | undefined): Promise<DhanStatus> {
    const publicFeed = dhanPublicFeedActive();
    const owner = this.isOwner(userId);
    const base: DhanStatus = {
      connected: false,
      mode: null,
      clientId: null,
      dataPlan: null,
      dataValidity: null,
      tokenValidity: null,
      tokenExpiresAt: null,
      publicFeed,
      error: null,
      errorCode: null,
    };
    let feed: ResolvedFeed;
    try {
      feed = this.resolve(userId);
    } catch {
      return base;
    }
    const connected: DhanStatus = { ...base, connected: true, mode: owner && feed.mode === "public" ? "owner" : feed.mode };
    // The shared feed is the owner's account: its details are the owner's alone.
    if (feed.mode === "public" && !owner) return connected;
    connected.clientId = maskClientId(feed.session.cred.clientId);
    try {
      const p = await this.profile(feed.session);
      connected.dataPlan = p.dataPlan;
      connected.dataValidity = p.dataValidity;
      connected.tokenValidity = p.tokenValidity;
    } catch (err) {
      connected.error = safeMessage(err, feed.session.secrets());
      connected.errorCode = err instanceof BrokerAccessError ? err.code : "broker_error";
    }
    connected.tokenExpiresAt = feed.session.tokenExpiresAt;
    if (!connected.error && feed.session.error) {
      connected.error = feed.session.error;
      connected.errorCode = "broker_error";
    }
    return connected;
  }

  /** Stops every live feed (shutdown, tests). */
  close() {
    for (const up of this.upstreams.values()) up.shutdown("The server is shutting down");
    this.upstreams.clear();
  }
}

// ---- The installed service (the adapter and hub are process-wide) ----

let installed: DhanService | null = null;

/** Makes `service` the one the Dhan adapter uses (createApp installs one on the app database). */
export function installDhanService(service: DhanService): DhanService {
  if (installed && installed !== service) installed.close();
  installed = service;
  return service;
}

/** The installed service; a database-less default (owner/public only) until createApp installs one. */
export function dhanService(): DhanService {
  installed ??= new DhanService();
  return installed;
}
