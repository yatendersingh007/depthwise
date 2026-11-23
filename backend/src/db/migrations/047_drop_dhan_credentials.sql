-- Owner decision (2026-11-23): users no longer connect their own Dhan accounts. Indian market data
-- comes only through the server's own Dhan login (DHAN_CLIENT_ID / DHAN_PIN / DHAN_TOTP_SECRET),
-- for the emails in DHAN_OWNER_EMAILS, or for everyone once DHAN_PUBLIC_FEED_LICENSED is on.
-- The saved logins of migration 046 are dropped so no user's PIN, TOTP secret or token stays stored.
DROP TABLE IF EXISTS broker_dhan;
