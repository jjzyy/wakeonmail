-- When the email arrived and when Muse reported the action done. ref is the random id Muse reports with.
ALTER TABLE events ADD COLUMN ref TEXT;
ALTER TABLE events ADD COLUMN received_at INTEGER;
ALTER TABLE events ADD COLUMN done_at INTEGER;
CREATE INDEX events_ref ON events(ref);
