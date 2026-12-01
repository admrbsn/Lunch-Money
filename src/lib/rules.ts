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

// ---------------------------------------------------------------------------------------------
// Version 2, written on Nov 30, 2026 after version 1 failed its gate (docs/backtest-results.md).
// Each change has a reason from outside this dataset. Fade and driver lag are dropped.
// Four ideas are being tested instead of one, so the pass bar is higher: a t-stat of 2.5.
// ---------------------------------------------------------------------------------------------

export const RULES_V2 = {
  // A. Pullback without the tight stop. Tight stops are known to hurt dip-buying: they sell the dip.
  bounceDays: 5, // exit once the close is back above its 5-day average
  maxHoldDays: 10, // or after 10 trading days
  disasterStopPct: 0.08, // a stop for disasters only
  sizeFactor: 0.5, // half-size bets, so the disaster stop costs the same dollars as the old stop

  // B. Deeper dips only: a real drop, not just any three down closes.
  deepDipPct: 0.04, // down 4% or more...
  deepDipWindowDays: 3, // ...over 3 days, while still in an uptrend

  // C. Market filter: only buy sector dips while the broad market is in an uptrend.
  marketSymbol: "SPY",

  // D. Sector momentum: once a month, hold the strongest two of the six, if they are in an uptrend.
  momentumLookbackDays: 126, // about six months
  momentumTop: 2,

  minTStat: 2.5,
} as const;

/** B. In an uptrend and down at least 4% over the last 3 days. */
export function deepDipSignal(bars: Bar[], i: number): Side | null {
  const w = RULES_V2.deepDipWindowDays;
  const trend = sma(bars, i, RULE_PARAMS.trendDays);
  if (trend === null || i < w) return null;
  return bars[i].c > trend && bars[i].c / bars[i - w].c - 1 <= -RULES_V2.deepDipPct ? "long" : null;
}

/** For C: the set of dates on which the market closed above its 200-day average. */
export function uptrendDates(market: Bar[]): Set<string> {
  const out = new Set<string>();
  for (let i = 0; i < market.length; i++) {
    const avg = sma(market, i, RULE_PARAMS.trendDays);
    if (avg !== null && market[i].c > avg) out.add(market[i].t);
  }
  return out;
}

/** C. The version 1 pullback entry, but only on days the market itself is in an uptrend. */
export function filteredPullbackSignal(bars: Bar[], i: number, marketUp: Set<string>): Side | null {
  return marketUp.has(bars[i].t) ? pullbackSignal(bars, i) : null;
}

// ---------------------------------------------------------------------------------------------
// Version 3, written on Nov 30, 2026. Goal: one or two trades a day, with individual stocks.
// Both tests below use symbols no earlier test touched, so their held-back periods are fresh.
// The stock list was fixed here, before the test ran. Three results are judged, so the bar stays 2.5.
// ---------------------------------------------------------------------------------------------

export const RULES_V3 = {
  // E. Event gap: a stock opens 4% or more away from yesterday's close and does not fade by the close.
  //    Follow it from the next open for up to 5 days. Long for gaps up, short for gaps down.
  gapPct: 0.04,
  gapHoldDays: 5,
  gapStopPct: 0.08,
  gapBetDollars: 100,
  // F. Rule C (market-filtered pullback) unchanged, on sector ETFs it has never been tested on.
  minTStat: 2.5,
} as const;

/** About 60 liquid names in the five areas the watchlist covers. Chosen before testing. */
export const STOCKS = [
  // Airlines
  "DAL", "UAL", "AAL", "LUV", "ALK", "JBLU",
  // Energy
  "XOM", "CVX", "COP", "EOG", "OXY", "DVN", "MPC", "VLO", "PSX", "SLB", "HAL", "FANG", "APA",
  // Homebuilders and home improvement
  "DHI", "LEN", "PHM", "TOL", "NVR", "KBH", "HD", "LOW", "BLDR",
  // Banks
  "JPM", "BAC", "WFC", "C", "USB", "PNC", "TFC", "KEY", "RF", "CFG", "FITB", "HBAN", "ZION", "MTB",
  // Retail and consumer
  "WMT", "TGT", "COST", "AMZN", "BBY", "DG", "DLTR", "ROST", "TJX", "M", "KSS", "ULTA", "LULU", "NKE", "SBUX", "MCD",
] as const;

/**
 * Added Dec 1, 2026 for the context engine only: large, heavily traded names across the rest of the market.
 * The backtests above never used these, so STOCKS stays as it was.
 */
export const MORE_STOCKS = [
  // Technology
  "AAPL", "MSFT", "NVDA", "GOOGL", "META", "TSLA", "AVGO", "ORCL", "CRM", "ADBE", "AMD", "INTC", "CSCO", "QCOM", "TXN", "IBM", "NOW", "INTU", "MU", "AMAT",
  "NFLX", "UBER", "PLTR", "PANW", "SHOP", "SNOW", "CRWD", "DELL", "COIN",
  // Health care
  "UNH", "JNJ", "LLY", "PFE", "MRK", "ABBV", "TMO", "ABT", "AMGN", "GILD", "BMY", "CVS", "MRNA", "ISRG",
  // Financials beyond the banks
  "GS", "MS", "AXP", "BLK", "SCHW", "V", "MA", "PYPL", "COF",
  // Industrials and transport
  "BA", "CAT", "DE", "GE", "HON", "UPS", "FDX", "LMT", "RTX", "UNP", "MMM",
  // Consumer, media, travel
  "DIS", "CMCSA", "PG", "KO", "PEP", "PM", "MDLZ", "CL", "GM", "F", "ABNB", "BKNG", "MAR", "CCL", "RCL", "CMG", "YUM",
  // Telecom, utilities, materials, property, pipelines
  "T", "VZ", "TMUS", "NEE", "DUK", "SO", "LIN", "FCX", "NEM", "AMT", "KMI", "WMB", "SHW",
] as const;

/** Every stock the context engine watches: news, movers, calendar, and Claude's daily call. */
export const WATCHED: readonly string[] = [...new Set<string>([...STOCKS, ...MORE_STOCKS])];

/** Sector and index ETFs outside the original six. */
export const MORE_ETFS = ["XLU", "XLP", "XLV", "XLK", "XLF", "XLI", "XLY", "XLB", "XLRE", "XLC", "SPY", "QQQ", "IWM", "SMH"] as const;

/** E. Signal on the gap day's close; the trade starts at the next open. */
export function eventGapSignal(bars: Bar[], i: number): Side | null {
  if (i < 1) return null;
  const gap = bars[i].o / bars[i - 1].c - 1;
  if (gap >= RULES_V3.gapPct && bars[i].c >= bars[i].o) return "long";
  if (gap <= -RULES_V3.gapPct && bars[i].c <= bars[i].o) return "short";
  return null;
}

// ---------------------------------------------------------------------------------------------
// What runs on paper (from Dec 2026). Rule C is the only rule that passed its gate, so it is the
// mechanical baseline. Same signal and exits as the backtest. The one known difference: the
// backtest buys at the open, the bot waits out the first minutes of trading before it buys.
// ---------------------------------------------------------------------------------------------

export const RULE_C_LIVE = {
  sleeve: "rule_c",
  symbols: ["JETS", "XLE", "XOP", "ITB", "KRE", "XRT", ...MORE_ETFS] as readonly string[],
  marketSymbol: RULES_V2.marketSymbol,
  stopPct: RULES_V2.disasterStopPct,
  bounceDays: RULES_V2.bounceDays,
  maxHoldDays: RULES_V2.maxHoldDays,
  /** Symbols scanned per one-minute tick, to stay inside the free plan's CPU limit. */
  batch: 5,
  /** A price older than this is not traded on. */
  maxPriceAgeMinutes: 15,
  /** Limit orders are placed this far through the last price, so they fill like a market order but can't fill wildly. */
  slipPct: 0.002,
  /** An order still unfilled after this long is cancelled and retried or dropped. */
  orderTimeoutMinutes: 5,
  /** On the last day of a hold, sell this close to the bell. */
  timeExitMinutesBeforeClose: 15,
} as const;

// ---------------------------------------------------------------------------------------------
// Version 4, written on Dec 1, 2026, before running it. Question: does rule C work on individual
// stocks, and if a single-stock dip tends to keep falling, is the short side the better bet?
// Rule C has only ever been tested on ETFs. The 151 watched stocks are the universe; 93 of them
// have never been in any test. Three results are judged, so the bar stays at a t-stat of 2.5.
// ---------------------------------------------------------------------------------------------

export const RULES_V4 = {
  betDollars: 100,
  // G1. Rule C exactly as it trades on ETFs: stock in an uptrend, 3 down closes, market in an uptrend. Buy.
  //     Uses rule C's own exits (RULES_V2: 8% stop, close back over the 5-day average, 10 days).
  // G2. The same signal, taken the other way: short the dip, betting a single-stock dip keeps going.
  //     Rule C's bounce exit makes no sense for a short (it would exit at once), so: 5% stop, 5 days.
  dipShortStopPct: 0.05,
  dipShortHoldDays: 5,
  // G3. Rule C's mirror image: stock in a downtrend, 3 up closes, market in a downtrend. Short the rally.
  //     Mirrored exits: 8% stop above, close back under the 5-day average, 10 days.
  minTStat: 2.5,
} as const;

/** G2. Rule C's entry, as a short. */
export function dipShortSignal(bars: Bar[], i: number, marketUp: Set<string>): Side | null {
  return filteredPullbackSignal(bars, i, marketUp) ? "short" : null;
}

/** G3. Downtrend, 3 up closes, and the market itself below its 200-day average (a known day, not a missing one). */
export function filteredFadeSignal(bars: Bar[], i: number, marketUp: Set<string>, marketKnown: Set<string>): Side | null {
  return marketKnown.has(bars[i].t) && !marketUp.has(bars[i].t) ? fadeSignal(bars, i) : null;
}

/** Dates on which the market has a 200-day average at all. */
export function trendKnownDates(market: Bar[]): Set<string> {
  const out = new Set<string>();
  for (let i = RULE_PARAMS.trendDays - 1; i < market.length; i++) out.add(market[i].t);
  return out;
}

// ---------------------------------------------------------------------------------------------
// Rule C on individual stocks, live on paper from Dec 2026 by Adam's call, BEFORE the version 4
// backtest was run. These two are experiments, not tested rules: their paper results are the test.
// Each has its own sleeve so its score never mixes with rule C on ETFs, which did pass.
//   - rule_c_stocks: rule C unchanged on the watched stocks (uptrend, 3 down closes, market up). Buy.
//   - rule_c_short:  its mirror image (downtrend, 3 up closes, market down). Short. Needs the Shorting switch.
// Both use rule C's exits: 8% stop, out once the close crosses back over the 5-day average, 10 days.
// ---------------------------------------------------------------------------------------------

export const STOCK_RULES = {
  longSleeve: "rule_c_stocks",
  shortSleeve: "rule_c_short",
  symbols: WATCHED as readonly string[],
} as const;

/** Sleeves whose positions are closed by rule C's "back over the 5-day average" exit. */
export const MECHANICAL_SLEEVES: readonly string[] = [RULE_C_LIVE.sleeve, STOCK_RULES.longSleeve, STOCK_RULES.shortSleeve];
