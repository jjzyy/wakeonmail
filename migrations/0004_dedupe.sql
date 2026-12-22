-- One event per email and alert, so a redelivered email can't alert twice. msg_key is a hash, not content.
ALTER TABLE events ADD COLUMN msg_key TEXT;
CREATE UNIQUE INDEX events_msg ON events(alert_id, msg_key);
