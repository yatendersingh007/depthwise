-- Why an alert is switched off by the system rather than by its owner (alerts/repo.ts).
-- 'plan_limit': paused when the plan's active alert limit dropped (billing downgrade).
-- NULL for everything else. A manual resume or any edit clears it; nothing is deleted.
-- Existing rows start at NULL.
ALTER TABLE alerts ADD COLUMN paused_reason TEXT;
