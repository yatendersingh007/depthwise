-- Who has had the one free AI request, by identity rather than by account: deleting an account and signing up
-- again (or using an alias of the same mailbox) must not give a second one. Rows hold only a hash and have no
-- foreign key, so they outlive the account. 'email' = sha256 of the normalised address, 'google' = of the Google
-- account id. The server-wide monthly and daily caps count the 'email' rows by claimed_at.
CREATE TABLE ai_free_claims (
  id_hash     TEXT PRIMARY KEY,
  kind        TEXT NOT NULL CHECK (kind IN ('email', 'google')),
  claimed_at  INTEGER NOT NULL
);
CREATE INDEX ai_free_claims_time ON ai_free_claims (kind, claimed_at);
