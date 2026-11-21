import type { DatabaseSync } from "node:sqlite";
import { sessionsRepo } from "./sessions.js";
import { userStateRepo } from "./userState.js";
import { usersRepo } from "./users.js";

/** Typed data access for the core tables. Feature modules may add their own repos alongside. */
export function createRepos(db: DatabaseSync) {
  return {
    users: usersRepo(db),
    sessions: sessionsRepo(db),
    userState: userStateRepo(db),
  };
}

export type Repos = ReturnType<typeof createRepos>;
