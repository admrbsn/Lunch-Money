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
  hold_days   INTEGER,                     -- for a pick: how long Claude wants it held
  thesis      TEXT,                        -- for a pick: why it should work
  wrong_if    TEXT,                        -- for a pick: what would prove it wrong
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
  picks         TEXT,                      -- comma-separated symbols, or NULL for no bet
  model         TEXT,
  input_tokens  INTEGER,
  output_tokens INTEGER,
  cost_cents    REAL,
  bought        TEXT,                      -- comma-separated symbols actually bought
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
  ('allowed_symbols', '["JETS","XLE","XOP","ITB","KRE","XRT","XLU","XLP","XLV","XLK","XLF","XLI","XLY","XLB","XLRE","XLC","SPY","QQQ","IWM","SMH","DAL","UAL","AAL","LUV","ALK","JBLU","XOM","CVX","COP","EOG","OXY","DVN","MPC","VLO","PSX","SLB","HAL","FANG","APA","DHI","LEN","PHM","TOL","NVR","KBH","HD","LOW","BLDR","JPM","BAC","WFC","C","USB","PNC","TFC","KEY","RF","CFG","FITB","HBAN","ZION","MTB","WMT","TGT","COST","AMZN","BBY","DG","DLTR","ROST","TJX","M","KSS","ULTA","LULU","NKE","SBUX","MCD","AAPL","MSFT","NVDA","GOOGL","META","TSLA","AVGO","ORCL","CRM","ADBE","AMD","INTC","CSCO","QCOM","TXN","IBM","NOW","INTU","MU","AMAT","NFLX","UBER","PLTR","PANW","SHOP","SNOW","CRWD","DELL","COIN","UNH","JNJ","LLY","PFE","MRK","ABBV","TMO","ABT","AMGN","GILD","BMY","CVS","MRNA","ISRG","GS","MS","AXP","BLK","SCHW","V","MA","PYPL","COF","BA","CAT","DE","GE","HON","UPS","FDX","LMT","RTX","UNP","MMM","DIS","CMCSA","PG","KO","PEP","PM","MDLZ","CL","GM","F","ABNB","BKNG","MAR","CCL","RCL","CMG","YUM","T","VZ","TMUS","NEE","DUK","SO","LIN","FCX","NEM","AMT","KMI","WMB","SHW"]'),
  ('news_bets_per_day', '3'),
  ('max_open', '10'),
  -- Claude: the model, a monthly spending guard, and the prices used to estimate cost.
  -- The estimate is a guard, not a bill: the Claude Console shows the real charge.
  ('claude_model', '"claude-opus-5-5"'),
  ('claude_budget_cents', '2000'),
  ('claude_input_cents_per_mtok', '500'),
  ('claude_output_cents_per_mtok', '2500');
