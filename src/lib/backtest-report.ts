// Runs every testable sleeve over the bars and builds the report the gate is judged on.

import type { Bar } from "./alpaca";
import { buyAndHoldPct, capConcurrent, DEFAULT_SIM, simulate, simulateMomentum, stats, verdict, type SimParams, type Trade } from "./backtest";
import { CANDLE_RULES, candleSignal, engulfingSignal, hammerDipSignal, hammerSignal, RULES_V5, deepDipSignal, driverLagSignal, eventGapSignal, fadeSignal, filteredPullbackSignal, dipShortSignal, filteredFadeSignal, MORE_ETFS, pullbackSignal, RULE_PARAMS, RULES_V2, RULES_V3, RULES_V4, STOCKS, trendKnownDates, uptrendDates, WATCHED } from "./rules";

export const UNIVERSE = ["JETS", "XLE", "XOP", "ITB", "KRE", "XRT"] as const;

export interface ReportOptions {
  /** Trades entered on or after this date are the held-back test. Rules were fixed before looking at them. */
  splitDate: string;
  notionalDollars: number;
  maxOpen: number;
  costBps: number;
  feed: string;
}

export const DEFAULT_REPORT: ReportOptions = { splitDate: "2022-01-01", notionalDollars: 250, maxOpen: 4, costBps: 5, feed: "sip" };

const yearsBetween = (a: string, b: string) => Math.max((Date.parse(b) - Date.parse(a)) / (365.25 * 86_400_000), 0.01);
const round = (x: number, dp = 2) => Math.round(x * 10 ** dp) / 10 ** dp;

export function buildReport(bars: Record<string, Bar[]>, opts: ReportOptions = DEFAULT_REPORT) {
  const sim = { ...DEFAULT_SIM, costBps: opts.costBps };
  const driver = bars[RULE_PARAMS.driverSymbol] ?? [];
  const driverByDate = new Map(driver.map((b) => [b.t, b.c] as const));

  const bySleeve: Record<string, Trade[]> = { pullback: [], fade: [], driver_lag: [] };
  for (const sym of UNIVERSE) {
    const b = bars[sym] ?? [];
    bySleeve.pullback.push(...simulate("pullback", sym, b, pullbackSignal, sim));
    bySleeve.fade.push(...simulate("fade", sym, b, fadeSignal, sim));
  }
  // Driver lag trades airlines only, and has no "bounce" exit: it waits for stop, target, or time.
  bySleeve.driver_lag.push(
    ...simulate("driver_lag", "JETS", bars.JETS ?? [], (bs, i) => driverLagSignal(bs, i, driverByDate), { ...sim, bounceDays: 0 }),
  );

  const allDates = UNIVERSE.flatMap((s) => (bars[s] ?? []).map((b) => b.t)).sort();
  const first = allDates[0] ?? opts.splitDate;
  const last = allDates[allDates.length - 1] ?? opts.splitDate;
  const split = (ts: Trade[]) => ({
    inSample: ts.filter((t) => t.entryDate < opts.splitDate),
    heldBack: ts.filter((t) => t.entryDate >= opts.splitDate),
  });

  const sleeves: Record<string, unknown> = {};
  for (const [name, ts] of Object.entries(bySleeve)) {
    const { inSample, heldBack } = split(ts);
    const held = stats(heldBack, opts.notionalDollars);
    const bySymbol: Record<string, { trades: number; expectancyPct: number | null }> = {};
    for (const sym of new Set(heldBack.map((t) => t.symbol))) {
      const s = stats(heldBack.filter((t) => t.symbol === sym), opts.notionalDollars);
      bySymbol[sym] = { trades: s.trades, expectancyPct: s.expectancyPct };
    }
    sleeves[name] = { verdict: verdict(held), inSample: stats(inSample, opts.notionalDollars), heldBack: held, heldBackBySymbol: bySymbol };
  }

  const combined = split(capConcurrent(Object.values(bySleeve).flat(), opts.maxOpen));
  const heldYears = yearsBetween(opts.splitDate, last);
  const portfolioHeld = stats(combined.heldBack, opts.notionalDollars);
  const byYear: Record<string, number> = {};
  for (const t of [...combined.inSample, ...combined.heldBack]) {
    const y = t.exitDate.slice(0, 4);
    byYear[y] = round((byYear[y] ?? 0) + t.ret * opts.notionalDollars);
  }

  const benchmark: Record<string, { inSamplePct: number | null; heldBackPct: number | null }> = {};
  for (const sym of UNIVERSE) {
    benchmark[sym] = { inSamplePct: buyAndHoldPct(bars[sym] ?? [], first, opts.splitDate), heldBackPct: buyAndHoldPct(bars[sym] ?? [], opts.splitDate, last) };
  }
  const heldVals = Object.values(benchmark).map((b) => b.heldBackPct).filter((x): x is number => x !== null);
  const avgHeld = heldVals.length ? heldVals.reduce((a, b) => a + b, 0) / heldVals.length : null;
  const maxDeployed = opts.notionalDollars * opts.maxOpen;

  return {
    generatedAt: new Date().toISOString(),
    rules: RULE_PARAMS,
    options: opts,
    data: {
      feed: opts.feed,
      from: first,
      to: last,
      bars: Object.fromEntries([...UNIVERSE, RULE_PARAMS.driverSymbol].map((s) => [s, (bars[s] ?? []).length])),
    },
    sleeves,
    portfolio: {
      note: `All sleeves together, never more than ${opts.maxOpen} positions open, $${opts.notionalDollars} per bet.`,
      inSample: stats(combined.inSample, opts.notionalDollars),
      heldBack: portfolioHeld,
      heldBackYears: round(heldYears, 1),
      heldBackDollarsPerYear: round(portfolioHeld.totalPnlDollars / heldYears),
      heldBackPctPerYearOnDeployed: round((portfolioHeld.totalPnlDollars / heldYears / maxDeployed) * 100),
      pnlDollarsByYear: Object.fromEntries(Object.entries(byYear).sort()),
    },
    benchmark: {
      note: "Buy and hold, price change over each period, dividends included.",
      bySymbol: benchmark,
      heldBackAvgPct: avgHeld === null ? null : round(avgHeld),
      heldBackAvgPctPerYear: avgHeld === null ? null : round(((1 + avgHeld / 100) ** (1 / heldYears) - 1) * 100),
      heldBackDollarsPerYearOnSameMoney: avgHeld === null ? null : round((((1 + avgHeld / 100) ** (1 / heldYears) - 1) * maxDeployed)),
    },
    gate: "A sleeve passes with 30+ held-back trades, a positive average after costs, and a t-stat of 2 or more.",
    caveats: [
      "Sleeves 4 (earnings drift) and 5 (Claude side bets) are not tested here: there is no earnings-date or news history to test them on.",
      "Shorts assume shares are always available to borrow, at no fee.",
      "Fills assume the opening price is obtainable. Real limit orders can miss.",
      `Costs are a flat ${opts.costBps} basis points per side. Real costs vary with the day.`,
      "The max-open cap makes the portfolio line a little pessimistic or optimistic depending on which trades get skipped.",
      "A good backtest is necessary, not sufficient. Paper and live results are what count.",
    ],
  };
}

/** Version 2: four long-only ideas, each judged separately. */
export function buildReportV2(bars: Record<string, Bar[]>, opts: ReportOptions = DEFAULT_REPORT) {
  const wide: SimParams = { stopPct: RULES_V2.disasterStopPct, targetPct: null, maxHoldDays: RULES_V2.maxHoldDays, bounceDays: RULES_V2.bounceDays, costBps: opts.costBps };
  const marketUp = uptrendDates(bars[RULES_V2.marketSymbol] ?? []);
  const dipBet = opts.notionalDollars * RULES_V2.sizeFactor;

  const runs: Record<string, { label: string; change: string; notional: number; slots: number; trades: Trade[] }> = {
    pullback_wide: { label: "A. Pullback, no tight stop", change: "Exit on the bounce or after 10 days; 8% disaster stop; half-size bets.", notional: dipBet, slots: UNIVERSE.length, trades: [] },
    deep_dip: { label: "B. Deeper dips only", change: "Enter only after a drop of 4% or more over 3 days. Same exits as A.", notional: dipBet, slots: UNIVERSE.length, trades: [] },
    pullback_filtered: { label: "C. Pullback with a market filter", change: "A, but only while SPY is above its 200-day average.", notional: dipBet, slots: UNIVERSE.length, trades: [] },
    momentum: { label: "D. Sector momentum", change: "Monthly: hold the strongest 2 of 6 by six-month return, if in an uptrend.", notional: opts.notionalDollars, slots: RULES_V2.momentumTop, trades: [] },
  };
  for (const sym of UNIVERSE) {
    const b = bars[sym] ?? [];
    runs.pullback_wide.trades.push(...simulate("pullback_wide", sym, b, pullbackSignal, wide));
    runs.deep_dip.trades.push(...simulate("deep_dip", sym, b, deepDipSignal, wide));
    runs.pullback_filtered.trades.push(...simulate("pullback_filtered", sym, b, (bs, i) => filteredPullbackSignal(bs, i, marketUp), wide));
  }
  runs.momentum.trades = simulateMomentum(Object.fromEntries(UNIVERSE.map((s) => [s, bars[s] ?? []])), {
    lookbackDays: RULES_V2.momentumLookbackDays, top: RULES_V2.momentumTop, trendDays: RULE_PARAMS.trendDays, costBps: opts.costBps,
  });

  const axis = (bars[UNIVERSE[0]] ?? []).map((b) => b.t);
  const first = axis[0] ?? opts.splitDate;
  const last = axis[axis.length - 1] ?? opts.splitDate;
  const heldDays = axis.filter((d) => d >= opts.splitDate).length;
  const heldYears = yearsBetween(opts.splitDate, last);

  const benchmark: Record<string, { inSamplePct: number | null; heldBackPct: number | null }> = {};
  for (const sym of UNIVERSE) {
    benchmark[sym] = { inSamplePct: buyAndHoldPct(bars[sym] ?? [], first, opts.splitDate), heldBackPct: buyAndHoldPct(bars[sym] ?? [], opts.splitDate, last) };
  }
  const heldVals = Object.values(benchmark).map((b) => b.heldBackPct).filter((x): x is number => x !== null);
  const avgHeld = heldVals.length ? heldVals.reduce((a, b) => a + b, 0) / heldVals.length : null;
  const holdPctPerYear = avgHeld === null ? null : round(((1 + avgHeld / 100) ** (1 / heldYears) - 1) * 100);

  const sleeves: Record<string, unknown> = {};
  for (const [name, run] of Object.entries(runs)) {
    const inSample = run.trades.filter((t) => t.entryDate < opts.splitDate);
    const heldBack = run.trades.filter((t) => t.entryDate >= opts.splitDate);
    const held = stats(heldBack, run.notional);
    const bySymbol: Record<string, { trades: number; expectancyPct: number | null }> = {};
    for (const sym of new Set(heldBack.map((t) => t.symbol))) {
      const s = stats(heldBack.filter((t) => t.symbol === sym), run.notional);
      bySymbol[sym] = { trades: s.trades, expectancyPct: s.expectancyPct };
    }
    // Share of the time the sleeve's money was actually in the market.
    const inMarket = heldDays > 0 ? heldBack.reduce((a, t) => a + t.days, 0) / (heldDays * run.slots) : 0;
    const moneyAtWork = run.notional * run.slots * inMarket;
    sleeves[name] = {
      label: run.label,
      change: run.change,
      betDollars: run.notional,
      verdict: verdict(held, RULES_V2.minTStat),
      inSample: stats(inSample, run.notional),
      heldBack: held,
      heldBackBySymbol: bySymbol,
      heldBackDollarsPerYear: round(held.totalPnlDollars / heldYears),
      heldBackTimeInMarketPct: round(inMarket * 100, 1),
      // What buy and hold would have made on the same average dollars over the same years.
      holdDollarsPerYearOnSameExposure: holdPctPerYear === null ? null : round((moneyAtWork * holdPctPerYear) / 100),
    };
  }

  return {
    generatedAt: new Date().toISOString(),
    version: 2,
    rules: RULES_V2,
    options: opts,
    data: { feed: opts.feed, from: first, to: last, bars: Object.fromEntries([...UNIVERSE, RULES_V2.marketSymbol].map((s) => [s, (bars[s] ?? []).length])) },
    sleeves,
    benchmark: { note: "Buy and hold, price change over each period, dividends included.", bySymbol: benchmark, heldBackAvgPct: avgHeld === null ? null : round(avgHeld), heldBackAvgPctPerYear: holdPctPerYear },
    gate: `A sleeve passes with 30+ held-back trades, a positive average after costs, and a t-stat of ${RULES_V2.minTStat} or more. The bar is higher than version 1 because four ideas are being tested at once.`,
    caveats: [
      "These rules were written after version 1's results were seen, so the held-back period is no longer fully fresh. Treat a pass as a reason to paper trade, not as proof.",
      "A, B and C are variations on one idea and share most of their trades. They are not three independent results.",
      "Fills assume the opening price is obtainable. Real limit orders can miss.",
      `Costs are a flat ${opts.costBps} basis points per side.`,
      "Momentum makes few trades, so its statistics are thin even over many years.",
    ],
  };
}

/** Version 3: event gaps on individual stocks, and rule C on ETFs it has not seen. */
export function buildReportV3(bars: Record<string, Bar[]>, opts: ReportOptions = DEFAULT_REPORT) {
  const marketUp = uptrendDates(bars[RULES_V2.marketSymbol] ?? []);
  const wide: SimParams = { stopPct: RULES_V2.disasterStopPct, targetPct: null, maxHoldDays: RULES_V2.maxHoldDays, bounceDays: RULES_V2.bounceDays, costBps: opts.costBps };
  const gap: SimParams = { stopPct: RULES_V3.gapStopPct, targetPct: null, maxHoldDays: RULES_V3.gapHoldDays, bounceDays: 0, costBps: opts.costBps };
  const dipBet = opts.notionalDollars * RULES_V2.sizeFactor;

  const gapTrades = STOCKS.flatMap((sym) => simulate("event_gap", sym, bars[sym] ?? [], eventGapSignal, gap));
  const runs: Record<string, { label: string; change: string; notional: number; universe: readonly string[]; trades: Trade[] }> = {
    gap_long: { label: "E1. Event gap up (long)", change: "Stock opens 4%+ above yesterday's close and holds it: buy the next open, hold up to 5 days, 8% stop.", notional: RULES_V3.gapBetDollars, universe: STOCKS, trades: gapTrades.filter((t) => t.side === "long") },
    gap_short: { label: "E2. Event gap down (short)", change: "Stock opens 4%+ below yesterday's close and stays down: short the next open, hold up to 5 days, 8% stop.", notional: RULES_V3.gapBetDollars, universe: STOCKS, trades: gapTrades.filter((t) => t.side === "short") },
    pullback_more_etfs: { label: "F. Rule C on 14 other ETFs", change: "The market-filtered pullback, unchanged, on sector and index ETFs it was never tested on.", notional: dipBet, universe: MORE_ETFS, trades: MORE_ETFS.flatMap((sym) => simulate("pullback_filtered", sym, bars[sym] ?? [], (bs, i) => filteredPullbackSignal(bs, i, marketUp), wide)) },
  };

  const axis = (bars[RULES_V2.marketSymbol] ?? []).map((b) => b.t);
  const first = axis[0] ?? opts.splitDate;
  const last = axis[axis.length - 1] ?? opts.splitDate;
  const heldDays = axis.filter((d) => d >= opts.splitDate).length;
  const heldYears = yearsBetween(opts.splitDate, last);

  const holdPerYear = (universe: readonly string[]) => {
    const vals = universe.map((s) => buyAndHoldPct(bars[s] ?? [], opts.splitDate, last)).filter((x): x is number => x !== null);
    if (!vals.length) return null;
    const avg = vals.reduce((a, b) => a + b, 0) / vals.length;
    return round(((1 + avg / 100) ** (1 / heldYears) - 1) * 100);
  };

  const sleeves: Record<string, unknown> = {};
  for (const [name, run] of Object.entries(runs)) {
    const inSample = run.trades.filter((t) => t.entryDate < opts.splitDate);
    const heldBack = run.trades.filter((t) => t.entryDate >= opts.splitDate);
    const held = stats(heldBack, run.notional);
    const bySymbol: Record<string, { trades: number; expectancyPct: number | null }> = {};
    for (const sym of new Set(heldBack.map((t) => t.symbol))) {
      const s = stats(heldBack.filter((t) => t.symbol === sym), run.notional);
      bySymbol[sym] = { trades: s.trades, expectancyPct: s.expectancyPct };
    }
    const positionDays = heldBack.reduce((a, t) => a + t.days, 0);
    const avgOpen = heldDays > 0 ? positionDays / heldDays : 0;
    const hold = holdPerYear(run.universe);
    sleeves[name] = {
      label: run.label,
      change: run.change,
      betDollars: run.notional,
      verdict: verdict(held, RULES_V3.minTStat),
      inSample: stats(inSample, run.notional),
      heldBack: held,
      heldBackBySymbol: bySymbol,
      heldBackDollarsPerYear: round(held.totalPnlDollars / heldYears),
      heldBackTradesPerYear: round(held.trades / heldYears, 0),
      heldBackAvgPositionsOpen: round(avgOpen, 1),
      heldBackTimeInMarketPct: round((avgOpen / run.universe.length) * 100, 1),
      holdDollarsPerYearOnSameExposure: hold === null ? null : round((run.notional * avgOpen * hold) / 100),
    };
  }

  const missing = [...STOCKS, ...MORE_ETFS].filter((s) => (bars[s] ?? []).length === 0);
  return {
    generatedAt: new Date().toISOString(),
    version: 3,
    rules: RULES_V3,
    options: opts,
    data: { feed: opts.feed, from: first, to: last, symbols: STOCKS.length + MORE_ETFS.length, missing },
    sleeves,
    benchmark: { note: "Buy and hold over the held-back period, average per year.", heldBackAvgPct: null, heldBackAvgPctPerYear: holdPerYear(STOCKS), etfsPctPerYear: holdPerYear(MORE_ETFS) },
    gate: `A sleeve passes with 30+ held-back trades, a positive average after costs, and a t-stat of ${RULES_V3.minTStat} or more.`,
    caveats: [
      "The stock list is today's survivors. Companies that failed or were bought (Spirit Airlines, Silicon Valley Bank, First Republic, Bed Bath & Beyond) are missing, which flatters long results and understates short ones.",
      "The gap rule uses price only. The live version would also require a news headline, which can't be tested on this data.",
      "Shorts assume shares can always be borrowed, at no fee. For stocks gapping down hard, that is often untrue.",
      "Fills assume the next day's opening price is obtainable.",
      `Costs are a flat ${opts.costBps} basis points per side. Single stocks on volatile days can cost more.`,
    ],
  };
}

/**
 * The report shared by version 4 and later: each sleeve's held-back results, its best and worst
 * symbols, each year by itself, and buy-and-hold of the same symbols for comparison.
 */
function multiReport(
  bars: Record<string, Bar[]>, opts: ReportOptions, market: Bar[], universe: readonly string[],
  runs: Record<string, { label: string; change: string; trades: Trade[]; judged?: boolean }>,
  head: { version: number; rules: unknown; betDollars: number; minTStat: number; benchmarkNote: string; caveats: string[] },
) {
  const axis = market.map((b) => b.t);
  const first = axis[0] ?? opts.splitDate;
  const last = axis[axis.length - 1] ?? opts.splitDate;
  const heldDays = axis.filter((d) => d >= opts.splitDate).length;
  const heldYears = yearsBetween(opts.splitDate, last);
  const holds = universe.map((s) => buyAndHoldPct(bars[s] ?? [], opts.splitDate, last)).filter((x): x is number => x !== null);
  const holdPerYear = holds.length ? round(((1 + holds.reduce((a, b) => a + b, 0) / holds.length / 100) ** (1 / heldYears) - 1) * 100) : null;

  const sleeves: Record<string, unknown> = {};
  for (const [name, run] of Object.entries(runs)) {
    const heldBack = run.trades.filter((t) => t.entryDate >= opts.splitDate);
    const held = stats(heldBack, head.betDollars);
    // The best and worst five stocks, so one name carrying the result is easy to spot.
    const per = [...new Set(heldBack.map((t) => t.symbol))].map((sym) => {
      const st = stats(heldBack.filter((t) => t.symbol === sym), head.betDollars);
      return [sym, { trades: st.trades, expectancyPct: st.expectancyPct }] as const;
    }).sort((a, b) => (b[1].expectancyPct ?? 0) - (a[1].expectancyPct ?? 0));
    const avgOpen = heldDays > 0 ? heldBack.reduce((a, t) => a + t.days, 0) / heldDays : 0;
    // Each year by itself: a rule that only worked in one year is not a rule.
    const byYear: Record<string, { trades: number; expectancyPct: number | null }> = {};
    for (const y of [...new Set(heldBack.map((t) => t.entryDate.slice(0, 4)))].sort()) {
      const st = stats(heldBack.filter((t) => t.entryDate.startsWith(y)), head.betDollars);
      byYear[y] = { trades: st.trades, expectancyPct: st.expectancyPct };
    }
    sleeves[name] = {
      label: run.label,
      change: run.change,
      betDollars: head.betDollars,
      verdict: run.judged === false ? "info" : verdict(held, head.minTStat),
      inSample: stats(run.trades.filter((t) => t.entryDate < opts.splitDate), head.betDollars),
      heldBack: held,
      heldBackBySymbol: Object.fromEntries([...per.slice(0, 5), ...per.slice(-5)]),
      heldBackByYear: byYear,
      heldBackDollarsPerYear: round(held.totalPnlDollars / heldYears),
      heldBackTradesPerYear: round(held.trades / heldYears, 0),
      heldBackAvgPositionsOpen: round(avgOpen, 1),
      heldBackTimeInMarketPct: round((avgOpen / universe.length) * 100, 1),
      holdDollarsPerYearOnSameExposure: holdPerYear === null ? null : round((head.betDollars * avgOpen * holdPerYear) / 100),
    };
  }

  return {
    generatedAt: new Date().toISOString(),
    version: head.version,
    rules: head.rules,
    options: opts,
    data: { feed: opts.feed, from: first, to: last, symbols: universe.length, missing: universe.filter((s) => (bars[s] ?? []).length === 0) },
    sleeves,
    benchmark: { note: head.benchmarkNote, heldBackAvgPct: null, heldBackAvgPctPerYear: holdPerYear },
    gate: `A sleeve passes with 30+ held-back trades, a positive average after costs, and a t-stat of ${head.minTStat} or more.`,
    caveats: head.caveats,
  };
}

/** Version 4: rule C on individual stocks, long and short, and its mirror image. */
export function buildReportV4(bars: Record<string, Bar[]>, opts: ReportOptions = DEFAULT_REPORT) {
  const market = bars[RULES_V2.marketSymbol] ?? [];
  const marketUp = uptrendDates(market);
  const marketKnown = trendKnownDates(market);
  const ruleC: SimParams = { stopPct: RULES_V2.disasterStopPct, targetPct: null, maxHoldDays: RULES_V2.maxHoldDays, bounceDays: RULES_V2.bounceDays, costBps: opts.costBps };
  const dipShort: SimParams = { stopPct: RULES_V4.dipShortStopPct, targetPct: null, maxHoldDays: RULES_V4.dipShortHoldDays, bounceDays: 0, costBps: opts.costBps };
  const universe: readonly string[] = WATCHED;
  const each = (sleeve: string, signal: (bs: Bar[], i: number) => "long" | "short" | null, p: SimParams) => universe.flatMap((sym) => simulate(sleeve, sym, bars[sym] ?? [], signal, p));

  const runs: Record<string, { label: string; change: string; trades: Trade[] }> = {
    stock_dip_long: { label: "G1. Rule C on stocks (buy the dip)", change: "Rule C unchanged, on 151 individual stocks: uptrend, 3 down closes, market in an uptrend. Buy the next open. 8% stop, out when the close is back over its 5-day average, or after 10 days.", trades: each("stock_dip_long", (bs, i) => filteredPullbackSignal(bs, i, marketUp), ruleC) },
    stock_dip_short: { label: "G2. Short the same dip", change: "The same signal taken the other way: short the next open, betting a single-stock dip keeps falling. 5% stop, 5 days.", trades: each("stock_dip_short", (bs, i) => dipShortSignal(bs, i, marketUp), dipShort) },
    stock_rally_short: { label: "G3. Mirror image (short the rally)", change: "Stock in a downtrend, 3 up closes, market in a downtrend. Short the next open. 8% stop, out when the close is back under its 5-day average, or after 10 days.", trades: each("stock_rally_short", (bs, i) => filteredFadeSignal(bs, i, marketUp, marketKnown), ruleC) },
  };

  return multiReport(bars, opts, market, universe, runs, {
    version: 4, rules: RULES_V4, betDollars: RULES_V4.betDollars, minTStat: RULES_V4.minTStat,
    benchmarkNote: "Buy and hold of the same 151 stocks over the held-back period, average per year.",
    caveats: [
      "The stock list is today's survivors. Companies that failed or were bought are missing. That flatters buying dips and understates shorting them.",
      "Shorts assume shares can always be borrowed at no fee, and that a whole-share position of about $100 exists. With $100 bets the live bot cannot short a stock over $150.",
      "With 151 stocks the rule fires far more often than the bot could trade. These are the results of every signal, not of the 3 a day the bot would take.",
      "Fills assume the next day's opening price is obtainable.",
      `Costs are a flat ${opts.costBps} basis points per side.`,
      "G1 and G2 trade the same days in opposite directions, so they are not two independent results.",
    ],
  });
}

/** Version 5: candlestick patterns, alone and as a filter on rule C's dips. */
export function buildReportV5(bars: Record<string, Bar[]>, opts: ReportOptions = DEFAULT_REPORT) {
  const market = bars[RULES_V2.marketSymbol] ?? [];
  const marketUp = uptrendDates(market);
  const ruleC: SimParams = { stopPct: RULES_V2.disasterStopPct, targetPct: null, maxHoldDays: RULES_V2.maxHoldDays, bounceDays: RULES_V2.bounceDays, costBps: opts.costBps };
  const universe: readonly string[] = CANDLE_RULES.symbols;
  const each = (sleeve: string, signal: (bs: Bar[], i: number) => "long" | "short" | null) => universe.flatMap((sym) => simulate(sleeve, sym, bars[sym] ?? [], signal, ruleC));
  const exits = "Buy the next open. 8% stop, out when the close is back over its 5-day average, or after 10 days.";
  const runs = {
    hammer: { label: "H1. Hammer after a pullback", change: `A hammer (small body on top, long lower wick) on a day after the stock fell over the past 5 days. Nothing else. ${exits}`, trades: each("hammer", hammerSignal) },
    engulfing: { label: "H2. Bullish engulfing after a pullback", change: `A green day whose body swallows the red day before, after a 5-day fall. Nothing else. ${exits}`, trades: each("engulfing", engulfingSignal) },
    candle_live: { label: "H3. The live candle rule", change: `Either pattern after a pullback, stock above its 200-day average, market in an uptrend. This is what trades on paper. ${exits}`, trades: each("candle_live", (bs, i) => candleSignal(bs, i, marketUp)) },
    hammer_dip: { label: "H4. Rule C dips that end in a hammer", change: `Rule C's dip (uptrend, 3 down closes, market up), only when the third down day is a hammer. Compare with the reference row below. ${exits}`, trades: each("hammer_dip", (bs, i) => hammerDipSignal(bs, i, marketUp)) },
    rule_c_reference: { label: "Reference: rule C dips, same symbols", change: `Rule C unchanged on the same 171 symbols, so H4 has something to beat. Not judged. ${exits}`, trades: each("rule_c_reference", (bs, i) => filteredPullbackSignal(bs, i, marketUp)), judged: false },
  };
  return multiReport(bars, opts, market, universe, runs, {
    version: 5, rules: RULES_V5, betDollars: RULES_V5.betDollars, minTStat: RULES_V5.minTStat,
    benchmarkNote: "Buy and hold of the same 171 symbols over the held-back period, average per year.",
    caveats: [
      "The stock list is today's survivors. Companies that failed or were bought are missing, which flatters any buy rule.",
      "Candles are read from daily bars adjusted for splits and dividends. On an adjustment day a candle's shape can be slightly off.",
      "With 171 symbols the rules fire far more often than the bot could trade. These are the results of every signal.",
      "Fills assume the next day's opening price is obtainable.",
      `Costs are a flat ${opts.costBps} basis points per side.`,
      "H3 overlaps H1 and H2 (it is their union with two filters), and H4 is a subset of the reference row, so the results are not independent.",
    ],
  });
}
