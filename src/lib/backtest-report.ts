// Runs every testable sleeve over the bars and builds the report the gate is judged on.

import type { Bar } from "./alpaca";
import { buyAndHoldPct, capConcurrent, DEFAULT_SIM, simulate, stats, verdict, type Trade } from "./backtest";
import { driverLagSignal, fadeSignal, pullbackSignal, RULE_PARAMS } from "./rules";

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
