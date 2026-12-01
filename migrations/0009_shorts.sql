-- Shorting: a switch, off until turned on from the settings form.
-- The trades table has had a side column since the start; nothing else changes shape.
INSERT OR IGNORE INTO settings (key, value) VALUES ('shorts_on', 'false');
