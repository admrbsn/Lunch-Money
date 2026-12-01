-- Rule C on individual stocks, and its mirror image on the short side. Both go on, on paper.
-- They were switched on by Adam's call before a backtest was run, so their paper results are the test.
-- The short rule also needs the Shorting switch, which this does not touch.
UPDATE settings SET value = json_set(value, '$.rule_c_stocks', json('true'), '$.rule_c_short', json('true')) WHERE key = 'sleeves';
