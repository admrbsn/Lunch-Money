-- Getting ready for real money (Dec 16, 2026).

-- Stop orders held at Alpaca, so a stop fires even when the bot is down. A day order, placed again each
-- morning: stop_order_day is the day the current one was placed (or tried), so a rejected stop is not
-- retried every minute. The bot's own stop check stays as the backup.
ALTER TABLE trades ADD COLUMN stop_order_id TEXT;
ALTER TABLE trades ADD COLUMN stop_order_day TEXT;
INSERT OR REPLACE INTO settings (key, value) VALUES ('broker_stops', 'true');

-- More paper bets for two weeks, to reach the 40-bet review sooner: same $100 bet, more of them.
-- Live mode ignores both: it is held to the ramp stage (stage 1: $100 bets, 2 open). Back to 10 and 3
-- around Dec 30.
UPDATE settings SET value = '16' WHERE key = 'max_open';
UPDATE settings SET value = '5' WHERE key = 'max_new_trades_per_day';
