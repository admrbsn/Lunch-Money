-- Five midday looks a day, up from three. Two of the five are kept for headlines and sudden moves (in code).
-- Only changes the value if it is still the original 3, so a number set by hand is left alone.
UPDATE settings SET value = '5' WHERE key = 'midday_looks_per_day' AND value = '3';
