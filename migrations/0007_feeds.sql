-- Number feeds: daily readings for the market backdrop (yields, VIX, crude, the dollar, credit).
-- One row per series per day. Values come from FRED and are a day or so behind by nature.
CREATE TABLE IF NOT EXISTS drivers (
  series TEXT NOT NULL,
  date TEXT NOT NULL,
  value REAL NOT NULL,
  PRIMARY KEY (series, date)
);

-- Let the calendar refresh once more today, so the Fed's Dec 9 decision shows up without waiting for tomorrow.
DELETE FROM settings WHERE key = 'calendar_refreshed';
