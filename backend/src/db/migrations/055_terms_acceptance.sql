-- When a user accepted the Terms and the Privacy Policy, and which draft they saw (backend/src/legal.ts).
-- Set at sign-up (email form: the checkbox; Google: the notice beside the button). Accounts created
-- before this migration keep NULL: they signed up before the pages existed.
ALTER TABLE users ADD COLUMN terms_accepted_at INTEGER;   -- unix ms
ALTER TABLE users ADD COLUMN terms_version TEXT;
