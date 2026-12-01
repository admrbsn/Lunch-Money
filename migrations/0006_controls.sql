-- Controls: settings you can edit from the dashboard, selling a position by hand,
-- and Telegram buttons.

ALTER TABLE trades ADD COLUMN close_requested INTEGER NOT NULL DEFAULT 0;  -- 1 = a human asked to sell it

INSERT OR IGNORE INTO settings (key, value) VALUES
  ('position_cents', '10000'),          -- bet size
  ('approve_news_bets', 'false');       -- true = Claude's picks wait for a tap in Telegram
