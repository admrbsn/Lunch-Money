-- The candle rule: a hammer or bullish engulfing candle after a pullback, stock and market in uptrends.
-- Switched on, on paper, by Adam's call before its backtest was run, so its paper results are the test.
-- It is an experiment with its own sleeve, so its score never mixes with the dip rule's.
UPDATE settings SET value = json_set(value, '$.candles', json('true')) WHERE key = 'sleeves';
