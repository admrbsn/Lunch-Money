-- Midday looks: Claude can be asked again during the day when something happens.

-- A stock can now be viewed more than once a day, so the one-view-per-day rule on `calls`
-- becomes one view per look. `look` is 0 for the morning call, 1 and up for midday looks.
CREATE TABLE calls_new (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  for_date    TEXT NOT NULL,
  symbol      TEXT NOT NULL,
  look        INTEGER NOT NULL DEFAULT 0,
  picked      INTEGER NOT NULL DEFAULT 0,
  verdict     TEXT NOT NULL,
  expected    TEXT NOT NULL,
  confidence  INTEGER,
  reason      TEXT,
  hold_days   INTEGER,
  thesis      TEXT,
  wrong_if    TEXT,
  context     TEXT,
  price_cents INTEGER NOT NULL,
  ret_0d      REAL,
  ret_1d      REAL,
  ret_3d      REAL,
  ret_5d      REAL,
  graded_at   TEXT,
  created_at  TEXT NOT NULL,
  UNIQUE (for_date, symbol, look)
);
INSERT INTO calls_new (id, for_date, symbol, look, picked, verdict, expected, confidence, reason, hold_days, thesis, wrong_if, context, price_cents, ret_0d, ret_1d, ret_3d, ret_5d, graded_at, created_at)
  SELECT id, for_date, symbol, 0, picked, verdict, expected, confidence, reason, hold_days, thesis, wrong_if, context, price_cents, ret_0d, ret_1d, ret_3d, ret_5d, graded_at, created_at FROM calls;
DROP TABLE calls;
ALTER TABLE calls_new RENAME TO calls;

-- One row per midday look: what set it off, what Claude said, what it cost.
CREATE TABLE looks (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  for_date      TEXT NOT NULL,
  look          INTEGER NOT NULL,
  reason        TEXT NOT NULL,
  market_read   TEXT,
  picks         TEXT,
  bought        TEXT,
  model         TEXT,
  input_tokens  INTEGER,
  output_tokens INTEGER,
  cost_cents    REAL,
  created_at    TEXT NOT NULL,
  UNIQUE (for_date, look)
);

INSERT OR IGNORE INTO settings (key, value) VALUES ('midday_looks_per_day', '3');
