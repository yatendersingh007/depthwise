-- Email ownership: an address is only trusted (Google linking by email, alert mail) once proven.

-- When the account email was proven: by Google (email_verified) or a confirmation link.
ALTER TABLE users ADD COLUMN email_verified_at INTEGER;
UPDATE users SET email_verified_at = created_at WHERE google_sub IS NOT NULL;

-- An alternate alert address waiting for its confirmation link; `email` holds confirmed addresses only.
ALTER TABLE alert_channels ADD COLUMN email_pending TEXT;
UPDATE alert_channels SET email_pending = email, email = NULL WHERE email IS NOT NULL;
