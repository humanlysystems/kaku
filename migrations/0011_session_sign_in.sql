-- Names the sign-in a session row belongs to. A session that moves to a new token keeps it, so both rows
-- count as one sign-in (otherSignIn in src/auth/sessions.ts). Rows from before this are told apart by
-- their start time.
ALTER TABLE sessions ADD COLUMN sign_in_id TEXT;
