-- Wrong guesses at the sign-up code, so it can't be found by trying every number.
ALTER TABLE users ADD COLUMN muse_code_tries INTEGER NOT NULL DEFAULT 0;
