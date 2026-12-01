-- Guardrail settings. Money in cents.
-- starting_capital_cents is the bot's own book. In paper mode Alpaca hands out $100,000,
-- so the bot ignores that balance and keeps score against this number instead.
INSERT INTO settings (key, value) VALUES
  ('starting_capital_cents', '250000'),
  ('peak_equity_cents', '250000'),
  ('kill_switch_tripped', 'false'),
  ('max_new_trades_per_day', '3'),
  ('open_delay_minutes', '15'),
  ('max_hold_days', '5');
