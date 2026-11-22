-- Helpful / wrong ratings on AI analyst answers, one per user and answer (a new rating replaces
-- the old one). Only the rating, the chart it was about and the tools the answer used are kept;
-- never the question or the answer text.

CREATE TABLE ai_feedback (
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  answer_id   TEXT NOT NULL,
  rating      TEXT NOT NULL CHECK (rating IN ('helpful', 'wrong')),
  symbol      TEXT,
  interval    TEXT,
  tools       TEXT NOT NULL DEFAULT '',   -- comma-separated tool names
  created_at  INTEGER NOT NULL,           -- unix ms
  PRIMARY KEY (user_id, answer_id)
) WITHOUT ROWID;

CREATE INDEX ai_feedback_created ON ai_feedback (created_at);
