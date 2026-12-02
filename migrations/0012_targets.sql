-- A profit target for Claude's bets. The distance is saved with the order; the price is set when it fills.
-- (target_cents has been in the table since the start, unused until now.)
ALTER TABLE trades ADD COLUMN target_pct REAL;
