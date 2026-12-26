-- The Cloudflare usage panel counts sent mail by UTC month (Cloudflare's billing month) under
-- 'mail_sent_utc'. Months before that count existed take their total from the per-kind counts,
-- which follow the site's time zone, so a month's first and last hours can be off by the offset.
-- A month that already has a UTC count keeps the larger of the two: mail sent after the deploy is in both.
INSERT INTO monthly_counts (month, name, count)
SELECT month, 'mail_sent_utc', SUM(count) FROM monthly_counts WHERE name LIKE 'mail\_sent:%' ESCAPE '\' GROUP BY month
ON CONFLICT (month, name) DO UPDATE SET count = MAX(count, excluded.count);
