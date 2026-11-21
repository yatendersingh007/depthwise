import express, { Router } from "express";
import { z } from "zod";
import { createAuthMiddleware, currentUser } from "../auth/middleware.js";
import type { AppContext } from "../context.js";
import { validationError } from "../http/validation.js";
import { limitsFor } from "../plans.js";

/**
 * Generic per-user JSON blobs synced from the browser.
 *   GET    /api/state              → { items: { [key]: { value, version, updatedAt } } }
 *   PUT    /api/state/:key         { value, version } → { key, version, updatedAt }
 *          `version` is the version the client last saw (0 to create). A mismatch is 409 with
 *          { error, current } where current is the stored item or null.
 *   DELETE /api/state/:key[?version=n]  → 204 (409 on a version mismatch)
 */
export const STATE_KEY_RE = /^[a-z][a-z0-9._:-]{0,63}$/;
export const MAX_STATE_VALUE_BYTES = 256 * 1024;

const putBody = z.object({
  value: z.unknown().refine((v) => v !== undefined, "value is required"),
  version: z.number().int().min(0),
});

export function stateRouter(ctx: AppContext): Router {
  const router = Router();
  const { requireAuth } = createAuthMiddleware(ctx);
  const repo = ctx.repos.userState;

  router.use(requireAuth);

  router.param("key", (req, res, next, key: string) => {
    if (!STATE_KEY_RE.test(key)) {
      res.status(400).json({ error: "Invalid state key" });
      return;
    }
    next();
  });

  router.get("/", (req, res) => {
    const items = Object.fromEntries(
      repo.list(currentUser(req).id).map(({ key, ...rest }) => [key, rest]),
    );
    res.json({ items });
  });

  // Body limit sits a little above the value limit so oversize values get a clear 413 below.
  router.put("/:key", express.json({ limit: MAX_STATE_VALUE_BYTES + 16 * 1024 }), (req, res) => {
    const user = currentUser(req);
    const key = String(req.params.key);
    const body = putBody.safeParse(req.body);
    if (!body.success) return validationError(res, body.error);

    const json = JSON.stringify(body.data.value);
    const bytes = Buffer.byteLength(json);
    if (bytes > MAX_STATE_VALUE_BYTES) {
      res.status(413).json({ error: `Value exceeds ${MAX_STATE_VALUE_BYTES / 1024} KB` });
      return;
    }

    const limits = limitsFor(user.plan);
    const usage = repo.usage(user.id);
    const existingBytes = repo.sizeOf(user.id, key); // 0 only for a new key: stored JSON is never empty
    if (existingBytes === 0 && usage.keys >= limits.stateKeys) {
      res.status(403).json({ error: `Your plan allows ${limits.stateKeys} synced items`, code: "limit_state_keys" });
      return;
    }
    if (usage.bytes - existingBytes + bytes > limits.stateBytes) {
      res.status(403).json({ error: "Synced storage quota exceeded", code: "limit_state_bytes" });
      return;
    }

    const result = repo.put(user.id, key, json, body.data.version);
    if (!result.ok) {
      res.status(409).json({ error: "Version conflict", current: result.current ?? null });
      return;
    }
    const { version, updatedAt } = result.item;
    res.json({ key, version, updatedAt });
  });

  router.delete("/:key", (req, res) => {
    const raw = req.query.version;
    const version = typeof raw === "string" && /^\d{1,15}$/.test(raw) ? Number(raw) : undefined;
    if (raw !== undefined && version === undefined) {
      res.status(400).json({ error: "Invalid version" });
      return;
    }
    const user = currentUser(req);
    const key = String(req.params.key);
    if (!repo.delete(user.id, key, version)) {
      res.status(409).json({ error: "Version conflict", current: repo.get(user.id, key) ?? null });
      return;
    }
    res.status(204).end();
  });

  return router;
}
