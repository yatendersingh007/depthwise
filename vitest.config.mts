import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// One project per workspace. Explicit includes keep vitest out of .claude/worktrees and build output.
// Both run in plain Node: the frontend tests cover pure libs, no DOM needed.
export default defineConfig({
  test: {
    pool: "forks",
    maxWorkers: 2,
    projects: [
      {
        extends: true,
        test: { name: "backend", root: "./backend", include: ["src/**/*.test.ts"], environment: "node" },
      },
      {
        extends: true,
        resolve: { alias: { "@": fileURLToPath(new URL("./frontend/src", import.meta.url)) } },
        test: { name: "frontend", root: "./frontend", include: ["src/**/*.test.ts"], environment: "node" },
      },
    ],
  },
});
