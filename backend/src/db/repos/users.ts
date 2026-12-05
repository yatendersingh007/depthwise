import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { PlanId } from "../../plans.js";

/** A user as exposed to the rest of the app (never includes the password hash). */
export interface User {
  id: string;
  email: string;
  displayName: string;
  plan: PlanId;
  /** True once the user proved they own `email` (Google or a confirmation link). */
  emailVerified: boolean;
  createdAt: number;
}

export interface UserRow {
  id: string;
  email: string;
  password_hash: string | null;
  display_name: string;
  plan: PlanId;
  google_sub: string | null;
  email_verified_at: number | null;
  created_at: number;
}

export const toUser = (r: UserRow): User => ({
  id: r.id,
  email: r.email,
  displayName: r.display_name,
  plan: r.plan,
  emailVerified: r.email_verified_at !== null,
  createdAt: r.created_at,
});

export interface NewUser {
  email: string;
  displayName: string;
  passwordHash?: string;
  googleSub?: string;
  /** Set when the provider vouches for the email (Google's email_verified). */
  emailVerified?: boolean;
  /** Terms and Privacy version the user accepted at sign-up (see legal.ts); stored with the time. */
  termsVersion?: string;
}

/**
 * Per-user rows a registrant can set up before anyone proves the email (delivery targets, pending
 * alerts, AI and exchange keys). They must not outlive the proof: see `takeOver`.
 */
export const PLANTED_TABLES = [
  "alerts",
  "alert_events",
  "alert_channels",
  "alert_push_subscriptions",
  "ai_byok_keys",
  "ai_byok_prefs",
  "api_keys",
  "execution_settings",
  "telegram_link_codes",
] as const;

export const normalizeEmail = (email: string) => email.trim().toLowerCase();

export function usersRepo(db: DatabaseSync) {
  const byId = db.prepare("SELECT * FROM users WHERE id = ?");
  const byEmail = db.prepare("SELECT * FROM users WHERE email = ?");
  const byGoogle = db.prepare("SELECT * FROM users WHERE google_sub = ?");
  const insert = db.prepare(
    "INSERT INTO users (id, email, password_hash, display_name, google_sub, email_verified_at, created_at, terms_accepted_at, terms_version) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
  );
  const setPlan = db.prepare("UPDATE users SET plan = ? WHERE id = ?");
  const setGoogle = db.prepare("UPDATE users SET google_sub = ?, email_verified_at = coalesce(email_verified_at, ?) WHERE id = ?");
  const dropPassword = db.prepare("UPDATE users SET password_hash = NULL WHERE id = ?");
  const dropSessions = db.prepare("DELETE FROM sessions WHERE user_id = ?");
  const dropGoogle = db.prepare("UPDATE users SET google_sub = NULL WHERE id = ?");
  const setVerified = db.prepare("UPDATE users SET email_verified_at = coalesce(email_verified_at, ?) WHERE id = ?");

  const one = (row: unknown) => row as UserRow | undefined;

  return {
    /** Throws a SQLite constraint error if the email (or Google account) is taken. */
    create(u: NewUser): User {
      const id = randomUUID();
      const now = Date.now();
      insert.run(id, normalizeEmail(u.email), u.passwordHash ?? null, u.displayName, u.googleSub ?? null, u.emailVerified ? now : null, now, u.termsVersion ? now : null, u.termsVersion ?? null);
      return toUser(one(byId.get(id))!);
    },
    findById: (id: string) => {
      const r = one(byId.get(id));
      return r && toUser(r);
    },
    findByGoogleSub: (sub: string) => {
      const r = one(byGoogle.get(sub));
      return r && toUser(r);
    },
    /** The user plus their sign-in methods, for login and account linking. */
    findCredentials(email: string): { user: User; passwordHash: string | null; googleSub: string | null } | undefined {
      const r = one(byEmail.get(normalizeEmail(email)));
      return r && { user: toUser(r), passwordHash: r.password_hash, googleSub: r.google_sub };
    },
    findByEmail: (email: string) => {
      const r = one(byEmail.get(normalizeEmail(email)));
      return r && toUser(r);
    },
    /** Links a Google account (which proved the email) and marks the email verified. */
    linkGoogle: (id: string, sub: string) => void setGoogle.run(sub, Date.now(), id),
    /**
     * Hands an account whose email was never proven to whoever just proved it. Everything someone
     * set up before that proof goes: the rows in PLANTED_TABLES always, and with `credentials` the
     * password and every session as well. `googleSub` links that Google account; `verify` marks
     * the email proven. One transaction, so a failure leaves the account as it was.
     */
    takeOver(id: string, opts: { credentials: boolean; googleSub?: string; verify?: boolean }) {
      db.exec("BEGIN");
      try {
        // Prepared here, not up front: a database part-way through its migrations (tests) lacks some tables.
        for (const t of PLANTED_TABLES) db.prepare(`DELETE FROM ${t} WHERE user_id = ?`).run(id);
        if (opts.credentials) {
          dropPassword.run(id);
          dropSessions.run(id);
        }
        if (opts.googleSub) setGoogle.run(opts.googleSub, Date.now(), id);
        else if (opts.verify) {
          // A Google identity that signed in before the address was proven never proved it either, so it goes too.
          dropGoogle.run(id);
          setVerified.run(Date.now(), id);
        }
        db.exec("COMMIT");
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    },
    markEmailVerified: (id: string) => void setVerified.run(Date.now(), id),
    setPlan: (id: string, plan: PlanId) => void setPlan.run(plan, id),
  };
}

export type UsersRepo = ReturnType<typeof usersRepo>;
