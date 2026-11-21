import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { PlanId } from "../../plans.js";

/** A user as exposed to the rest of the app (never includes the password hash). */
export interface User {
  id: string;
  email: string;
  displayName: string;
  plan: PlanId;
  createdAt: number;
}

export interface UserRow {
  id: string;
  email: string;
  password_hash: string | null;
  display_name: string;
  plan: PlanId;
  google_sub: string | null;
  created_at: number;
}

export const toUser = (r: UserRow): User => ({
  id: r.id,
  email: r.email,
  displayName: r.display_name,
  plan: r.plan,
  createdAt: r.created_at,
});

export interface NewUser {
  email: string;
  displayName: string;
  passwordHash?: string;
  googleSub?: string;
}

export const normalizeEmail = (email: string) => email.trim().toLowerCase();

export function usersRepo(db: DatabaseSync) {
  const byId = db.prepare("SELECT * FROM users WHERE id = ?");
  const byEmail = db.prepare("SELECT * FROM users WHERE email = ?");
  const byGoogle = db.prepare("SELECT * FROM users WHERE google_sub = ?");
  const insert = db.prepare(
    "INSERT INTO users (id, email, password_hash, display_name, google_sub, created_at) VALUES (?, ?, ?, ?, ?, ?)",
  );
  const setPlan = db.prepare("UPDATE users SET plan = ? WHERE id = ?");
  const setGoogle = db.prepare("UPDATE users SET google_sub = ? WHERE id = ?");

  const one = (row: unknown) => row as UserRow | undefined;

  return {
    /** Throws a SQLite constraint error if the email (or Google account) is taken. */
    create(u: NewUser): User {
      const id = randomUUID();
      insert.run(id, normalizeEmail(u.email), u.passwordHash ?? null, u.displayName, u.googleSub ?? null, Date.now());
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
    /** The user plus their password hash, for login. */
    findCredentials(email: string): { user: User; passwordHash: string | null } | undefined {
      const r = one(byEmail.get(normalizeEmail(email)));
      return r && { user: toUser(r), passwordHash: r.password_hash };
    },
    findByEmail: (email: string) => {
      const r = one(byEmail.get(normalizeEmail(email)));
      return r && toUser(r);
    },
    linkGoogle: (id: string, sub: string) => void setGoogle.run(sub, id),
    setPlan: (id: string, plan: PlanId) => void setPlan.run(plan, id),
  };
}

export type UsersRepo = ReturnType<typeof usersRepo>;
