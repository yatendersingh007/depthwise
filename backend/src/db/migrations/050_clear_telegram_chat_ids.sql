-- Telegram chat ids saved before the link flow (049, alerts/telegramLink.ts) were typed by users,
-- with no proof the chat belonged to them: anyone could point alerts at somebody else's chat.
-- Clear them all. `telegram_cleared` marks the rows that had one, so the Channels view can say once
-- "Link Telegram again to keep getting alerts there"; linking again (or unlinking) resets it.
ALTER TABLE alert_channels ADD COLUMN telegram_cleared INTEGER NOT NULL DEFAULT 0;
UPDATE alert_channels SET telegram_cleared = 1 WHERE telegram_chat_id IS NOT NULL AND telegram_chat_id <> '';
UPDATE alert_channels SET telegram_chat_id = NULL WHERE telegram_chat_id IS NOT NULL;
