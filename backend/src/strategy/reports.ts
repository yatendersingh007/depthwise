import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import express, { Router } from "express";
import { z } from "zod";
import { createAuthMiddleware, currentUser } from "../auth/middleware.js";
import { rateLimit } from "../auth/rateLimit.js";
import type { AppContext } from "../context.js";
import { validationError } from "../http/validation.js";

/**
 * Shareable read-only Strategy Lab reports (strategy-37).
 *   POST   /api/strategy/reports        { snapshot } → 201 { id, title, createdAt }   (signed in)
 *   GET    /api/strategy/reports        → { reports: [{ id, title, bytes, views, createdAt }], limit }   (signed in, own)
 *   GET    /api/strategy/reports/:id    → { id, title, createdAt, snapshot }   (anyone with the link)
 *   DELETE /api/strategy/reports/:id    → 204   (owner)
 *
 * The snapshot is the frontend's frozen copy of one backtest (frontend/src/lib/strategy/share.ts):
 * stored as opaque JSON with a size cap and a few required fields, and re-validated by the page
 * that shows it. Ids are 128-bit random, so a link can't be guessed; reports never expire and stop
 * working when their owner deletes them or the account.
 */

export const MAX_REPORT_BYTES = 450 * 1024;
export const MAX_REPORTS_PER_USER = 100;
const ID_RE = /^[A-Za-z0-9_-]{22}$/;

const snapshotSchema = z
  .object({
    v: z.literal(1),
    title: z.string().trim().min(1).max(120),
    symbols: z.array(z.string().max(40)).min(1).max(8),
    interval: z.string().min(1).max(10),
    metrics: z.record(z.string(), z.unknown()),
  })
  .passthrough();

const postBody = z.object({ snapshot: snapshotSchema });

export interface ReportRow {
  id: string;
  title: string;
  bytes: number;
  views: number;
  createdAt: number;
}

export function reportsRepo(db: DatabaseSync) {
  const insert = db.prepare("INSERT INTO strategy_reports (id, user_id, title, snapshot, bytes, created_at) VALUES (?, ?, ?, ?, ?, ?)");
  const byId = db.prepare("SELECT id, title, snapshot, created_at FROM strategy_reports WHERE id = ?");
  const bump = db.prepare("UPDATE strategy_reports SET views = views + 1 WHERE id = ?");
  const mine = db.prepare("SELECT id, title, bytes, views, created_at FROM strategy_reports WHERE user_id = ? ORDER BY created_at DESC LIMIT ?");
  const count = db.prepare("SELECT COUNT(*) AS n FROM strategy_reports WHERE user_id = ?");
  const remove = db.prepare("DELETE FROM strategy_reports WHERE id = ? AND user_id = ?");
  return {
    create(userId: string, title: string, json: string, now = Date.now()) {
      const id = randomBytes(16).toString("base64url");
      insert.run(id, userId, title, json, Buffer.byteLength(json), now);
      return { id, title, createdAt: now };
    },
    get(id: string) {
      const r = byId.get(id) as { id: string; title: string; snapshot: string; created_at: number } | undefined;
      if (!r) return null;
      bump.run(id);
      return { id: r.id, title: r.title, createdAt: Number(r.created_at), snapshot: JSON.parse(r.snapshot) as unknown };
    },
    list(userId: string, limit = MAX_REPORTS_PER_USER): ReportRow[] {
      return (mine.all(userId, limit) as { id: string; title: string; bytes: number; views: number; created_at: number }[]).map((r) => ({
        id: r.id,
        title: r.title,
        bytes: Number(r.bytes),
        views: Number(r.views),
        createdAt: Number(r.created_at),
      }));
    },
    count: (userId: string) => Number((count.get(userId) as { n: number }).n),
    delete: (id: string, userId: string) => Number(remove.run(id, userId).changes) > 0,
  };
}

export function strategyRouter(ctx: AppContext): Router {
  const router = Router();
  const { requireAuth } = createAuthMiddleware(ctx);
  const repo = reportsRepo(ctx.db);
  // Creating links is cheap to abuse. Reading them is public, so the per IP backstop (app.ts) covers the mount.
  const createLimit = rateLimit({ windowMs: 60 * 60_000, max: 30 }, { message: "Too many shared reports this hour. Try again later." });

  router.param("id", (_req, res, next, id: string) => {
    if (!ID_RE.test(id)) {
      res.status(404).json({ error: "Report not found" });
      return;
    }
    next();
  });

  router.post("/reports", requireAuth, createLimit, express.json({ limit: MAX_REPORT_BYTES + 8 * 1024 }), (req, res) => {
    const user = currentUser(req);
    const body = postBody.safeParse(req.body);
    if (!body.success) return validationError(res, body.error);
    const json = JSON.stringify(body.data.snapshot);
    if (Buffer.byteLength(json) > MAX_REPORT_BYTES) {
      res.status(413).json({ error: `Report exceeds ${Math.round(MAX_REPORT_BYTES / 1024)} KB` });
      return;
    }
    if (repo.count(user.id) >= MAX_REPORTS_PER_USER) {
      res.status(403).json({ error: `You can keep up to ${MAX_REPORTS_PER_USER} shared reports. Delete an old one first.`, code: "limit_reports" });
      return;
    }
    res.status(201).json(repo.create(user.id, body.data.snapshot.title, json));
  });

  router.get("/reports", requireAuth, (req, res) => {
    res.json({ reports: repo.list(currentUser(req).id), limit: MAX_REPORTS_PER_USER });
  });

  router.get("/reports/:id", (req, res) => {
    const report = repo.get(String(req.params.id));
    if (!report) {
      res.status(404).json({ error: "Report not found" });
      return;
    }
    // Public, but not for search engines or shared caches.
    res.setHeader("Cache-Control", "private, max-age=60");
    res.setHeader("X-Robots-Tag", "noindex");
    res.json(report);
  });

  router.delete("/reports/:id", requireAuth, (req, res) => {
    if (!repo.delete(String(req.params.id), currentUser(req).id)) {
      res.status(404).json({ error: "Report not found" });
      return;
    }
    res.status(204).end();
  });

  return router;
}
