-- The context engine: Claude's daily call, its score, and the calendar.

-- One row per stock Claude looked at on a day, picked or not. Graded later against what the price did.
CREATE TABLE calls (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  for_date    TEXT NOT NULL,
  symbol      TEXT NOT NULL,
  picked      INTEGER NOT NULL DEFAULT 0,
  verdict     TEXT NOT NULL,               -- buy or pass
  expected    TEXT NOT NULL,               -- up, down, unclear: Claude's direction call, scored even when not traded
  confidence  INTEGER,                     -- 1 to 5
  reason      TEXT,
  context     TEXT,                        -- JSON: exactly what Claude was shown
  price_cents INTEGER NOT NULL,            -- price when the call was made
  ret_0d      REAL,                        -- return from the call price to that day's close, then 1, 3, 5 trading days on
  ret_1d      REAL,
  ret_3d      REAL,
  ret_5d      REAL,
  graded_at   TEXT,
  created_at  TEXT NOT NULL,
  UNIQUE (for_date, symbol)
);

-- One row per day: the overall call and what it cost.
CREATE TABLE call_days (
  for_date      TEXT PRIMARY KEY,
  market_read   TEXT,
  pick          TEXT,                      -- symbol, or NULL for no bet
  hold_days     INTEGER,
  thesis        TEXT,
  wrong_if      TEXT,
  model         TEXT,
  input_tokens  INTEGER,
  output_tokens INTEGER,
  cost_cents    REAL,
  trade_id      INTEGER,
  note          TEXT,                      -- why there was no call, when there was none
  created_at    TEXT NOT NULL
);

CREATE TABLE calendar (
  id     INTEGER PRIMARY KEY AUTOINCREMENT,
  date   TEXT NOT NULL,
  kind   TEXT NOT NULL,                    -- earnings or economic
  symbol TEXT NOT NULL DEFAULT '',
  label  TEXT NOT NULL,
  detail TEXT,
  UNIQUE (date, kind, symbol, label)
);
CREATE INDEX calendar_date ON calendar (date);

-- Each trade carries its own exit settings, so different kinds of bets can share one engine.
ALTER TABLE trades ADD COLUMN stop_pct REAL;
ALTER TABLE trades ADD COLUMN max_hold_days INTEGER;
ALTER TABLE trades ADD COLUMN label TEXT;

INSERT OR REPLACE INTO settings (key, value) VALUES
  ('allowed_symbols', '["JETS","XLE","XOP","ITB","KRE","XRT","XLU","XLP","XLV","XLK","XLF","XLI","XLY","XLB","XLRE","XLC","SPY","QQQ","IWM","SMH","DAL","UAL","AAL","LUV","ALK","JBLU","XOM","CVX","COP","EOG","OXY","DVN","MPC","VLO","PSX","SLB","HAL","FANG","APA","DHI","LEN","PHM","TOL","NVR","KBH","HD","LOW","BLDR","JPM","BAC","WFC","C","USB","PNC","TFC","KEY","RF","CFG","FITB","HBAN","ZION","MTB","WMT","TGT","COST","AMZN","BBY","DG","DLTR","ROST","TJX","M","KSS","ULTA","LULU","NKE","SBUX","MCD"]'),
  ('news_bets_per_day', '1'),
  ('claude_model', '"claude-sonnet-5-5"'),
  ('claude_budget_cents', '500'),
  ('claude_input_cents_per_mtok', '200'),
  ('claude_output_cents_per_mtok', '1000');
