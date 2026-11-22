-- Per-alert in-app feedback and the webhook body format.

-- Whether a firing shows a toast and plays the chime while the app is open (both on by default).
ALTER TABLE alerts ADD COLUMN notify_toast INTEGER NOT NULL DEFAULT 1;
ALTER TABLE alerts ADD COLUMN notify_sound INTEGER NOT NULL DEFAULT 1;

-- 'envelope': the signed JSON envelope (event, alert, price, message, readings).
-- 'message':  the alert's own message as the body, application/json when it is JSON, else text/plain.
ALTER TABLE alert_channels ADD COLUMN webhook_format TEXT NOT NULL DEFAULT 'envelope';
