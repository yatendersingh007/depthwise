import { defineConfig } from "vitest/config";

// Explicit include keeps vitest out of .claude/worktrees and build output.
export default defineConfig({
  test: {
    include: ["backend/src/**/*.test.ts", "frontend/src/**/*.test.ts"],
    environment: "node",
    pool: "forks",
    maxWorkers: 2,
  },
});
