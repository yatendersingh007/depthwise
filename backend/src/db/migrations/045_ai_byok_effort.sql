-- AI analyst: a reasoning-effort choice per saved own key (Settings → AI provider). NULL = the
-- provider's default (for Anthropic keys: the analyst's default effort). Allowed values depend on the
-- provider (backend/src/ai/providers/presets.ts `efforts`) and are checked by the API, not here.
ALTER TABLE ai_byok_keys ADD COLUMN effort TEXT;
