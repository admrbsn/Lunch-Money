-- Risk filters (Dec 16, 2026).

-- Short interest from FINRA, newest report per symbol, refreshed daily (FINRA publishes twice a month).
CREATE TABLE IF NOT EXISTS short_interest (
  symbol           TEXT PRIMARY KEY,
  settlement_date  TEXT NOT NULL,
  shares_short     REAL NOT NULL,
  avg_daily_volume REAL NOT NULL,
  days_to_cover    REAL NOT NULL,
  updated_at       TEXT NOT NULL
);

-- At most this many open bets in one group of stocks that move together (src/lib/sectors.ts).
INSERT OR IGNORE INTO settings (key, value) VALUES ('max_per_sector', '3');
