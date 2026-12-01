-- FRED's Fed press-release feed is dated every day, so it was showing a "Fed decision" daily.
-- Remove those rows. The calendar no longer imports them.
DELETE FROM calendar WHERE label = 'Fed decision';

-- Dec 1, 2026: the first daily call failed because the request used a setting the model refuses.
-- Clear that day's "failed" marker so the fixed bot can make today's call.
DELETE FROM call_days WHERE for_date = '2026-12-01' AND picks IS NULL AND note LIKE 'Claude did not answer%';
DELETE FROM settings WHERE key = 'call';
