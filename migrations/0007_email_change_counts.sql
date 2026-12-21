-- Changing the sign-in email, and monthly counts for Settings › Email.

-- A requested change of a person's sign-in email. The link mailed to the new address holds a random
-- token stored only as a hash; it works once within 24 hours and only while the account still has
-- the address it had when the change was asked for.
CREATE TABLE email_changes (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id),
  old_email TEXT NOT NULL,
  new_email TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX email_changes_user ON email_changes (user_id, used_at);

-- Counts that outlive the rows they count: mail_outbox rows are deleted after a day, so the number
-- of sign-in codes sent this month is kept here, one row per month (YYYY-MM in the site's time zone)
-- and name, such as "mail_sent:sign_in_code".
CREATE TABLE monthly_counts (
  month TEXT NOT NULL,
  name TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (month, name)
);
