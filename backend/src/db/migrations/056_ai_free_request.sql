-- One free AI request per account, for life (replaces the monthly plan credits). NULL = not used yet.
-- ai_usage keeps counting requests and tokens per month, for reporting only.
ALTER TABLE users ADD COLUMN ai_free_used_at INTEGER;
