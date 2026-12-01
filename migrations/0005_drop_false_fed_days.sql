-- FRED's Fed press-release feed is dated every day, so it was showing a "Fed decision" daily.
-- Remove those rows. The calendar no longer imports them.
DELETE FROM calendar WHERE label = 'Fed decision';
