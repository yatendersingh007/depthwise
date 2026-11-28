-- One-time codes that prove a Telegram chat belongs to a Depthwise account (alerts/telegramLink.ts).
--
-- The signed-in user asks for a code and sends "/start <code>" to the bot; the chat id is stored
-- only from that bot message. The code itself is never stored: `code_hash` is the SHA-256 of it,
-- and `selector` is its first 11 characters (a lookup key that does not reveal the 128 secret bits).
-- A code is valid until `expires_at` (about 10 minutes), is deleted when used, and is burned after
-- too many wrong guesses (`attempts`). A new code replaces the user's older ones.
CREATE TABLE telegram_link_codes (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    TEXT    NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  selector   TEXT    NOT NULL UNIQUE,
  code_hash  TEXT    NOT NULL,
  expires_at INTEGER NOT NULL,
  attempts   INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX telegram_link_codes_user ON telegram_link_codes (user_id);
