-- Gmail's latest forwarding confirmation link for the user, encrypted, so the setup page can offer it.
ALTER TABLE users ADD COLUMN gmail_confirm TEXT;
ALTER TABLE users ADD COLUMN gmail_confirm_at INTEGER;
