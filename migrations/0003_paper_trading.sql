-- Paper trading: order tracking on trades, richer headlines, and the paper-phase settings.

-- status: pending_entry -> open -> pending_exit -> closed, or cancelled if the entry never filled.
ALTER TABLE trades ADD COLUMN status TEXT NOT NULL DEFAULT 'open';
ALTER TABLE trades ADD COLUMN exit_order_id TEXT;
ALTER TABLE trades ADD COLUMN order_sent_at TEXT;      -- when the current pending order was sent
ALTER TABLE trades ADD COLUMN created_at TEXT;
ALTER TABLE trades ADD COLUMN notional_cents INTEGER;
CREATE INDEX trades_status ON trades (mode, status);

ALTER TABLE headlines ADD COLUMN symbols TEXT;         -- JSON list of tickers the source tagged
ALTER TABLE headlines ADD COLUMN published_at TEXT;

-- Paper phase: rule C on the 20 broad ETFs, $100 bets, up to 8 open.
INSERT OR REPLACE INTO settings (key, value) VALUES
  ('allowed_symbols', '["JETS","XLE","XOP","ITB","KRE","XRT","XLU","XLP","XLV","XLK","XLF","XLI","XLY","XLB","XLRE","XLC","SPY","QQQ","IWM","SMH"]'),
  ('sleeves', '{"rule_c":true,"news_bet":true}'),
  ('max_open', '8'),
  ('max_new_trades_per_day', '3'),
  ('max_news_alerts_per_day', '12');
