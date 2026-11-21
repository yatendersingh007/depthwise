import type { Response } from "express";
import type { ZodError } from "zod";

/** 400 with the first validation message and per-field issues. */
export function validationError(res: Response, error: ZodError) {
  const issues = error.issues.map((i) => ({ path: i.path.join("."), message: i.message }));
  res.status(400).json({ error: issues[0]?.message ?? "Invalid request", issues });
}
