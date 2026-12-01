-- Lunch Money: first tables. Money is stored in cents (integers) to avoid rounding errors.

CREATE TABLE settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,              -- JSON
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE config_history (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  key        TEXT NOT NULL,
  old_value  TEXT,
  new_value  TEXT NOT NULL,
  reason     TEXT,
  changed_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE trades (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  mode         TEXT NOT NULL CHECK (mode IN ('paper', 'live')),
  shadow       INTEGER NOT NULL DEFAULT 0,   -- 1 = what the rules alone would have done
  sleeve       TEXT NOT NULL,                -- pullback, fade, driver_lag, earnings_drift, side_bet
  symbol       TEXT NOT NULL,
  side         TEXT NOT NULL CHECK (side IN ('long', 'short')),
  qty          REAL NOT NULL,
  entry_cents  INTEGER,
  stop_cents   INTEGER,
  target_cents INTEGER,
  exit_cents   INTEGER,
  exit_reason  TEXT,                         -- target, stop, time, manual
  pnl_cents    INTEGER,
  signal       TEXT,                         -- JSON: the values that triggered the entry
  brief_id     INTEGER,
  broker_order_id TEXT,
  opened_at    TEXT,
  closed_at    TEXT
);
CREATE INDEX trades_open ON trades (mode, closed_at);

CREATE TABLE briefs (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  for_date   TEXT NOT NULL,
  symbol     TEXT NOT NULL,
  verdict    TEXT NOT NULL CHECK (verdict IN ('ok', 'reduce', 'stand_aside')),
  reason     TEXT,
  cost_cents INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (for_date, symbol)
);

CREATE TABLE headlines (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  dedupe_key TEXT NOT NULL UNIQUE,
  source     TEXT NOT NULL,
  headline   TEXT NOT NULL,
  url        TEXT,
  group_id   TEXT NOT NULL,
  phrase     TEXT NOT NULL,
  tier       TEXT NOT NULL CHECK (tier IN ('alert', 'brief')),
  score      TEXT,                           -- JSON from the scorer, when scored
  seen_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE events (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  level      TEXT NOT NULL CHECK (level IN ('info', 'warn', 'error')),
  kind       TEXT NOT NULL,
  detail     TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Starting defaults: paper mode, ramp stage 1, not paused.
INSERT INTO settings (key, value) VALUES
  ('paused', 'false'),
  ('ramp_stage', '1'),
  ('weekly_loss_limit_cents', '6000'),
  ('kill_switch_drawdown_cents', '30000'),
  ('short_floor_equity_cents', '210000'),
  ('side_bet_cap_cents', '15000'),
  ('side_bets_per_week', '2'),
  ('allowed_symbols', '["JETS","XLE","XOP","ITB","KRE","XRT"]'),
  ('sleeves', '{"pullback":true,"fade":true,"driver_lag":true,"earnings_drift":true,"side_bet":true}');
