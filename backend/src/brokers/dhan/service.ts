import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { DATA_DIR, dhanOwnerCredentials, dhanOwnerEmails } from "../../config.js";
import { BrokerAccessError } from "../../exchanges/errors.js";
import { UpstreamError } from "../../exchanges/http.js";
import { Upstream } from "../../exchanges/upstream.js";
import type { Candle, TopicSource } from "../../exchanges/types.js";
import { createSecretBox, SECRET_REQUIREMENT, type SecretBox } from "../../security/secretBox.js";
import { DhanApiError, DhanLoginError, fetchProfile, feedUrl, generateAccessToken, type DhanFetch, type DhanProfile } from "./client.js";
import { createDhanFeed } from "./feed.js";
import { fetchKlines, type DhanInterval } from "./history.js";
import { DhanInstruments, type DhanInstrument, type MasterFetch } from "./instruments.js";
import { AUTH_DISCONNECTS } from "./packets.js";
import { dhanPublicFeedActive } from "./provider.js";
import { safeMessage } from "./redact.js";
import { dhanRepo, UNREADABLE, type DhanRepo } from "./repo.js";
import { DhanSession, fingerprintOf, type DhanCredential, type SessionDeps } from "./session.js";
import { isBase32Secret, normalizeBase32 } from "./totp.js";
import { parseIstLocal } from "./time.js";

/**
 * Who gets which Dhan feed, and the sessions and live sockets behind them.
 *
 *   - DHAN_PUBLIC_FEED_LICENSED on (and the owner's env login complete): everyone, signed in or not,
 *     shares the owner's feed ("public"). Only with a vendor licence on record.
 *   - Otherwise a signed-in user whose verified email is in DHAN_OWNER_EMAILS uses the env login
 *     ("owner"); any other signed-in user uses the login they saved ("totp" or "token"); everyone
 *     else is refused (401 signed out, 403 broker_not_connected).
 *
 * A session (token, budget) is per Dhan login; a live socket is per app user ("holder"), so two app
 * accounts never share an upstream even when they share a login, and the hub's per-user keys hold.
 */

export type FeedMode = "owner" | "totp" | "token" | "public";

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
  /** The user may save their own login here (encryption configured, not an owner). */
  canSave: boolean;
  /** A saved login of this user (even while the public feed or owner login is used instead). */
  saved: { mode: "totp" | "token"; clientId: string; savedAt: number } | null;
  /** Last problem with this feed (redacted), e.g. a failed login or an expired token. */
  error: string | null;
  errorCode: string | null;
}

export type SaveInput = { mode: "totp"; clientId: string; pin: string; totpSecret: string } | { mode: "token"; clientId: string; accessToken: string };

/** A refused save, with its HTTP status and code. */
export class DhanSaveError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "DhanSaveError";
  }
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
}

/** A live feed source the service can restart or stop. */
export type FeedSource = TopicSource & { restart(immediate?: boolean): void; shutdown(error: string): void };

export const maskClientId = (id: string) => (id.length <= 4 ? "****" : `${"*".repeat(Math.min(6, id.length - 4))}${id.slice(-4)}`);

const NOT_CONNECTED = "Connect your Dhan account in Settings to see Indian market data";
const SIGN_IN = "Sign in to see Indian market data";
const PROFILE_TTL_MS = 5 * 60_000;
let feedCounter = 0;

export class DhanService {
  readonly instruments: DhanInstruments;
  readonly repo: DhanRepo | null;
  private readonly fetch: DhanFetch;
  private readonly now: () => number;
  private readonly sessions = new Map<string, DhanSession>();
  private readonly users = new Map<string, { version: number; cred: DhanCredential; savedToken: { token: string; expiresAt: number } | null } | null>();
  private readonly upstreams = new Map<string, FeedSource>();
  private readonly profiles = new Map<string, { at: number; value: Promise<DhanProfile> }>();
  private readonly emails: ((userId: string) => { email: string; verified: boolean } | null) | null;
  private readonly box: SecretBox | null;
  private readonly dataDir: string | null;

  constructor(private readonly deps: DhanServiceDeps = {}) {
    this.fetch = deps.fetch ?? (globalThis.fetch as unknown as DhanFetch);
    this.now = deps.now ?? Date.now;
    this.instruments =
      deps.instruments ?? new DhanInstruments({ fetch: deps.masterFetch, dataDir: deps.dataDir === undefined ? DATA_DIR : deps.dataDir, now: this.now });
    const db = deps.db ?? null;
    const box = createSecretBox("encryptionSecret" in deps ? deps.encryptionSecret : process.env.KEY_ENCRYPTION_SECRET);
    this.box = box;
    this.dataDir = deps.dataDir === undefined ? DATA_DIR : deps.dataDir;
    this.repo = db ? dhanRepo(db, box) : null;
    if (db) {
      const stmt = db.prepare("SELECT email, email_verified_at FROM users WHERE id = ?");
      this.emails = (userId) => {
        const r = stmt.get(userId) as { email: string; email_verified_at: number | null } | undefined;
        return r ? { email: r.email.toLowerCase(), verified: r.email_verified_at !== null } : null;
      };
    } else this.emails = null;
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
  private sessionFor(cred: DhanCredential, savedToken: { token: string; expiresAt: number } | null = null): DhanSession {
    const have = this.sessions.get(cred.key);
    if (have && have.fingerprint === fingerprintOf(cred)) return have;
    const userId = cred.key.startsWith("user:") ? cred.key.slice(5) : null;
    const owner = cred.key === "owner";
    const session = new DhanSession(cred, {
      fetch: this.fetch,
      now: this.now,
      paceMs: this.deps.paceMs,
      savedToken: owner ? this.readOwnerToken(cred.clientId) : savedToken,
      onToken: owner ? (t) => this.writeOwnerToken(cred.clientId, t) : userId && this.repo ? (t) => this.repo!.saveToken(userId, cred.clientId, t) : undefined,
    });
    this.sessions.set(cred.key, session);
    return session;
  }

  /** The user's saved login (cached until it is saved again), or null. Throws BrokerAccessError when unreadable. */
  private savedCredential(userId: string) {
    if (!this.repo) return null;
    const meta = this.repo.saved(userId);
    if (!meta) {
      this.users.delete(userId);
      return null;
    }
    const cached = this.users.get(userId);
    if (cached && cached.version === meta.version) return cached;
    let loaded;
    try {
      loaded = this.repo.load(userId);
    } catch {
      throw new BrokerAccessError("broker_not_connected", UNREADABLE);
    }
    if (!loaded) return null;
    this.users.set(userId, loaded);
    return loaded;
  }

  /** The feed for a requester; throws BrokerAccessError (401 / 403) when there is none. */
  resolve(userId: string | undefined): ResolvedFeed {
    if (dhanPublicFeedActive()) return { session: this.sessionFor(this.ownerCredential()!), mode: "public", holder: "public", shared: true };
    if (!userId) throw new BrokerAccessError("auth_required", SIGN_IN);
    if (this.isOwner(userId)) return { session: this.sessionFor(this.ownerCredential()!), mode: "owner", holder: userId, shared: false };
    const saved = this.savedCredential(userId);
    if (!saved) throw new BrokerAccessError("broker_not_connected", NOT_CONNECTED);
    return { session: this.sessionFor(saved.cred, saved.savedToken), mode: saved.cred.mode, holder: userId, shared: false };
  }

  /** A listed instrument, or UpstreamError 400. */
  async instrument(symbol: string): Promise<DhanInstrument> {
    const inst = await this.instruments.get(symbol);
    if (!inst) throw new UpstreamError("Dhan", 400, `DHAN:${symbol} is not listed`);
    return inst;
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
      seed: async (inst, interval: DhanInterval): Promise<Candle | null> => {
        const bars = await fetchKlines(current().session, inst, interval, { limit: 2 }, this.now());
        return bars.at(-1) ?? null;
      },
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
    const savedMeta = userId && this.repo ? this.repo.saved(userId) : null;
    const base: DhanStatus = {
      connected: false,
      mode: null,
      clientId: null,
      dataPlan: null,
      dataValidity: null,
      tokenValidity: null,
      tokenExpiresAt: null,
      publicFeed,
      canSave: !!userId && !owner && !!this.repo?.available,
      saved: savedMeta ? { mode: savedMeta.mode, clientId: maskClientId(savedMeta.clientId), savedAt: savedMeta.savedAt } : null,
      error: null,
      errorCode: null,
    };
    let feed: ResolvedFeed;
    try {
      feed = this.resolve(userId);
    } catch (err) {
      if (err instanceof BrokerAccessError && err.message === UNREADABLE) return { ...base, error: err.message, errorCode: "broker_unreadable" };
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

  /**
   * Checks a login with Dhan (signs in, or reads the profile with a pasted token), then stores it
   * encrypted and switches the user's live feed over to it. Throws DhanSaveError.
   */
  async save(userId: string, input: SaveInput): Promise<DhanStatus> {
    if (this.isOwner(userId)) throw new DhanSaveError(409, "broker_owner", "Your Dhan login comes from the server configuration and can't be changed here");
    if (!this.repo?.available) throw new DhanSaveError(503, "broker_unavailable", `Saving a Dhan login is not available on this server: ${SECRET_REQUIREMENT}`);
    const clientId = input.clientId.trim();
    let token: { token: string; expiresAt: number } | null = null;
    let tokenExpiresAt: number | null = null;
    let profile: DhanProfile | null = null;
    if (input.mode === "totp") {
      const totpSecret = normalizeBase32(input.totpSecret);
      const secrets = [input.pin, totpSecret];
      try {
        const t = await generateAccessToken(this.fetch, { clientId, pin: input.pin, totpSecret }, this.now());
        token = { token: t.token, expiresAt: t.expiresAt };
      } catch (err) {
        if (err instanceof DhanLoginError && err.reason === "rejected") {
          throw new DhanSaveError(400, "dhan_login_rejected", `${safeMessage(err, secrets)}. Check your client ID, PIN and TOTP secret.`);
        }
        if (err instanceof DhanLoginError && err.reason === "throttled") {
          throw new DhanSaveError(429, "dhan_login_throttled", `${safeMessage(err, secrets)} Try again in 2 minutes.`);
        }
        throw new DhanSaveError(502, "dhan_unreachable", safeMessage(err, secrets));
      }
      profile = await fetchProfile(this.fetch, { token: token.token, clientId }).catch(() => null);
      input = { mode: "totp", clientId, pin: input.pin, totpSecret };
    } else {
      const secrets = [input.accessToken];
      try {
        profile = await fetchProfile(this.fetch, { token: input.accessToken, clientId });
      } catch (err) {
        if (err instanceof DhanApiError && (err.authFailed || err.status === 400)) {
          throw new DhanSaveError(400, "dhan_token_rejected", "Dhan did not accept this access token for that client ID. Generate a new one on web.dhan.co.");
        }
        throw new DhanSaveError(502, "dhan_unreachable", safeMessage(err, secrets));
      }
      const t = parseIstLocal(profile.tokenValidity);
      tokenExpiresAt = Number.isFinite(t) ? t : null;
    }
    if (profile?.dhanClientId && profile.dhanClientId !== clientId) {
      throw new DhanSaveError(400, "dhan_client_mismatch", "That login belongs to a different Dhan client ID");
    }
    this.repo.save(userId, input.mode === "totp" ? input : { mode: "token", clientId, accessToken: input.accessToken, tokenExpiresAt }, this.now());
    this.users.delete(userId);
    this.sessions.delete(`user:${userId}`);
    if (token) {
      this.repo.saveToken(userId, clientId, token, this.now());
      // Reuse the token we just got: a second login within the same TOTP step would be refused.
      const saved = this.savedCredential(userId);
      if (saved) this.sessionFor(saved.cred, token);
    }
    // A live socket reconnects at once with the new login (browsers keep their subscriptions).
    this.upstreams.get(userId)?.restart(true);
    return this.status(userId);
  }

  /** Forgets the user's saved login and stops their live feed. Owners' env logins can't be removed. */
  remove(userId: string): DhanStatus | Promise<DhanStatus> {
    if (this.isOwner(userId)) throw new DhanSaveError(409, "broker_owner", "Your Dhan login comes from the server configuration and can't be removed here");
    this.repo?.remove(userId);
    this.users.delete(userId);
    const session = this.sessions.get(`user:${userId}`);
    if (session) this.profiles.delete(session.fingerprint);
    this.sessions.delete(`user:${userId}`);
    const up = this.upstreams.get(userId);
    if (up) {
      up.shutdown("Your Dhan account was disconnected");
      this.upstreams.delete(userId);
    }
    return this.status(userId);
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

export { isBase32Secret };
