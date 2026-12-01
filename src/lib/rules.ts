// The trading rules, written down BEFORE looking at any backtest result.
// The backtest and (later) the live bot both read these, so they can never drift apart.
// Changing a number here after seeing results is how backtests lie. If a rule changes,
// it gets a new name and is tested on data it has not seen.

import type { Bar } from "./alpaca";

export const RULE_PARAMS = {
  trendDays: 200, // "uptrend" means the close is above its 200-day average
  streakDays: 3, // consecutive down (or up) closes that trigger an entry
  bounceDays: 5, // exit once the close is back above (below) its 5-day average
  stopPct: 0.035,
  targetPct: 0.04,
  maxHoldDays: 5,
  driverSymbol: "USO", // crude oil proxy for the driver-lag sleeve
  driverMovePct: 0.05, // crude must move at least this much over 3 days
  driverLagPct: 0.01, // and airlines must have moved less than this the "right" way
  driverWindowDays: 3,
} as const;

export type Side = "long" | "short";

/** Average close of the `n` days ending at index `i`, or null if there is not enough history. */
export function sma(bars: Bar[], i: number, n: number): number | null {
  if (i < n - 1) return null;
  let sum = 0;
  for (let k = i - n + 1; k <= i; k++) sum += bars[k].c;
  return sum / n;
}

function streak(bars: Bar[], i: number, n: number, dir: 1 | -1): boolean {
  if (i < n) return false;
  for (let k = i - n + 1; k <= i; k++) {
    if (dir === -1 ? !(bars[k].c < bars[k - 1].c) : !(bars[k].c > bars[k - 1].c)) return false;
  }
  return true;
}

/** Sleeve 1. Uptrend, then 3 down closes in a row: buy the dip. */
export function pullbackSignal(bars: Bar[], i: number): Side | null {
  const trend = sma(bars, i, RULE_PARAMS.trendDays);
  if (trend === null) return null;
  return bars[i].c > trend && streak(bars, i, RULE_PARAMS.streakDays, -1) ? "long" : null;
}

/** Sleeve 2. Downtrend, then 3 up closes in a row: short the rally. */
export function fadeSignal(bars: Bar[], i: number): Side | null {
  const trend = sma(bars, i, RULE_PARAMS.trendDays);
  if (trend === null) return null;
  return bars[i].c < trend && streak(bars, i, RULE_PARAMS.streakDays, 1) ? "short" : null;
}

/**
 * Sleeve 3. Crude moved hard over 3 days and airlines have not reacted yet:
 * crude down and JETS flat-or-down means buy JETS; crude up and JETS flat-or-up means short it.
 * `driverByDate` maps a date to the driver's close.
 */
export function driverLagSignal(bars: Bar[], i: number, driverByDate: Map<string, number>): Side | null {
  const w = RULE_PARAMS.driverWindowDays;
  if (i < w) return null;
  const dNow = driverByDate.get(bars[i].t);
  const dThen = driverByDate.get(bars[i - w].t);
  if (!dNow || !dThen) return null;
  const driverMove = dNow / dThen - 1;
  const ownMove = bars[i].c / bars[i - w].c - 1;
  if (driverMove <= -RULE_PARAMS.driverMovePct && ownMove < RULE_PARAMS.driverLagPct) return "long";
  if (driverMove >= RULE_PARAMS.driverMovePct && ownMove > -RULE_PARAMS.driverLagPct) return "short";
  return null;
}
