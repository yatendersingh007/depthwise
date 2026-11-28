-- Previous closes for Dhan day-change columns, kept across restarts so a market list does not have
-- to read them again one history call at a time (brokers/dhan/prevCloseStore.ts).
--
-- One row per login, instrument and session: `prev_close` is the close the change of the IST trading
-- date `session_date` is measured from. A new session is a new key, so the value rolls over by
-- itself when the next session opens, and rows of other dates are never reused. `login` is the
-- fingerprint of the Dhan login that read it (a one-way hash), so one login's reads are never
-- served to another's. Rows older than two weeks are deleted at start-up.
CREATE TABLE dhan_prev_close (
  login        TEXT    NOT NULL,
  session_date TEXT    NOT NULL,
  instrument   TEXT    NOT NULL,
  prev_close   REAL    NOT NULL,
  source       TEXT    NOT NULL,
  updated_at   INTEGER NOT NULL,
  PRIMARY KEY (login, session_date, instrument)
) WITHOUT ROWID;
