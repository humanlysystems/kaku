-- Spam from one network, looked up whenever a visitor sends a comment or message (src/forms/network.ts).
CREATE INDEX comments_spam_network ON comments (ip_hash) WHERE status = 'spam';
CREATE INDEX messages_spam_network ON messages (ip_hash) WHERE status = 'spam';
