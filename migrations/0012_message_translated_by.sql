-- Which AI provider translated a contact message, such as "workers-ai", so Messages can name it. Messages
-- translated before this have none.
ALTER TABLE messages ADD COLUMN translated_by TEXT;
