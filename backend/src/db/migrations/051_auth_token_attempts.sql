-- Wrong passwords tried against one confirmation link (auth/confirmAttempts.ts), kept on the link's
-- own row so a server restart cannot hand out a fresh allowance. A newly mailed link is a new row
-- (starts at 0); the row, and so the count, goes when the link is revoked or swept after it expires.
-- Existing rows start at 0.
ALTER TABLE auth_tokens ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0;
