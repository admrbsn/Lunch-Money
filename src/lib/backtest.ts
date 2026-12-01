// Backtest engine. Daily bars in, trades and honest statistics out.
//
// How it avoids fooling us:
// - A signal is read from a day's CLOSE and acted on at the NEXT day's OPEN. No peeking.
// - If a day's range touches both the stop and the target, the stop is assumed to hit first.
// - A gap through the stop fills at the open, which is worse than the stop price.
// - Every trade pays a cost on the way in and on the way out.
// - Results are split by date. Rules were fixed before the held-back period was looked at.

import type { Bar } from "./alpaca";
import { RULE_PARAMS, sma, type Side } from "./rules";

export interface SimParams {
  stopPct: number;
  /** Profit target as a fraction, or null for no target. */
  targetPct: number | null;
  maxHoldDays: number;
  /** Exit once the close crosses back over this many days' average. 0 disables it. */
  bounceDays: number;
  /** Cost per side, in basis points (5 = 0.05%). Covers the spread and slippage. */
  costBps: number;
}

export interface Trade {
  sleeve: string;
  symbol: string;
  side: Side;
  entryDate: string;
  entryPrice: number;
  exitDate: string;
  exitPrice: number;
  exitReason: "stop" | "target" | "bounce" | "time" | "end";
  /** Return after costs, as a fraction (0.01 = 1%). */
  ret: number;
  days: number;
}

export type SignalFn = (bars: Bar[], i: number) => Side | null;

export function simulate(sleeve: string, symbol: string, bars: Bar[], signal: SignalFn, p: SimParams): Trade[] {
  const trades: Trade[] = [];
  const cost = (2 * p.costBps) / 10_000;
  let i = 0;

  while (i < bars.length - 1) {
    const side = signal(bars, i);
    if (!side) {
      i++;
      continue;
    }
    const entryIdx = i + 1;
    const entry = bars[entryIdx].o;
    const dir = side === "long" ? 1 : -1;
    const stop = entry * (1 - dir * p.stopPct);
    const target = p.targetPct === null ? null : entry * (1 + dir * p.targetPct);

    let exitIdx = -1;
    let exitPrice = 0;
    let reason: Trade["exitReason"] = "end";
    let bouncePending = false;

    for (let d = entryIdx; d < bars.length; d++) {
      const b = bars[d];

      if (d > entryIdx) {
        // A bounce seen at yesterday's close is acted on at today's open.
        if (bouncePending) {
          exitIdx = d; exitPrice = b.o; reason = "bounce";
          break;
        }
        // Gaps: the open is already beyond a level, so that is the fill.
        if (dir * (b.o - stop) <= 0) { exitIdx = d; exitPrice = b.o; reason = "stop"; break; }
        if (target !== null && dir * (b.o - target) >= 0) { exitIdx = d; exitPrice = b.o; reason = "target"; break; }
      }

      const worst = side === "long" ? b.l : b.h;
      const best = side === "long" ? b.h : b.l;
      if (dir * (worst - stop) <= 0) { exitIdx = d; exitPrice = stop; reason = "stop"; break; }
      if (target !== null && dir * (best - target) >= 0) { exitIdx = d; exitPrice = target; reason = "target"; break; }

      const held = d - entryIdx + 1;
      if (held >= p.maxHoldDays) { exitIdx = d; exitPrice = b.c; reason = "time"; break; }

      if (p.bounceDays > 0) {
        const avg = sma(bars, d, p.bounceDays);
        if (avg !== null && dir * (b.c - avg) > 0) bouncePending = true;
      }
    }

    if (exitIdx === -1) {
      // Ran out of data with the position open: mark it at the last close.
      exitIdx = bars.length - 1; exitPrice = bars[exitIdx].c; reason = "end";
    }

    trades.push({
      sleeve, symbol, side,
      entryDate: bars[entryIdx].t, entryPrice: entry,
      exitDate: bars[exitIdx].t, exitPrice,
      exitReason: reason,
      ret: dir * (exitPrice / entry - 1) - cost,
      days: exitIdx - entryIdx + 1,
    });
    // The exit day's close can be the next signal.
    i = Math.max(exitIdx, i + 1);
  }
  return trades;
}

export interface Stats {
  trades: number;
  winRate: number | null;
  avgWinPct: number | null;
  avgLossPct: number | null;
  /** Average return per trade after costs, in percent. This is the number that matters. */
  expectancyPct: number | null;
  /** How many standard errors the average is away from zero. Under about 2, it could easily be luck. */
  tStat: number | null;
  profitFactor: number | null;
  totalPnlDollars: number;
  maxDrawdownDollars: number;
  avgDays: number | null;
  exits: Record<string, number>;
}

const round = (x: number, dp = 2) => Math.round(x * 10 ** dp) / 10 ** dp;

export function stats(trades: Trade[], notionalDollars: number): Stats {
  const n = trades.length;
  const exits: Record<string, number> = {};
  for (const t of trades) exits[t.exitReason] = (exits[t.exitReason] ?? 0) + 1;
  if (n === 0) {
    return { trades: 0, winRate: null, avgWinPct: null, avgLossPct: null, expectancyPct: null, tStat: null, profitFactor: null, totalPnlDollars: 0, maxDrawdownDollars: 0, avgDays: null, exits };
  }
  const wins = trades.filter((t) => t.ret > 0);
  const losses = trades.filter((t) => t.ret <= 0);
  const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
  const mean = sum(trades.map((t) => t.ret)) / n;
  const variance = n > 1 ? sum(trades.map((t) => (t.ret - mean) ** 2)) / (n - 1) : 0;
  const se = Math.sqrt(variance / n);
  const grossWin = sum(wins.map((t) => t.ret));
  const grossLoss = -sum(losses.map((t) => t.ret));

  let equity = 0, peak = 0, maxDd = 0;
  for (const t of [...trades].sort((a, b) => a.exitDate.localeCompare(b.exitDate))) {
    equity += t.ret * notionalDollars;
    peak = Math.max(peak, equity);
    maxDd = Math.max(maxDd, peak - equity);
  }

  return {
    trades: n,
    winRate: round(wins.length / n, 3),
    avgWinPct: wins.length ? round((grossWin / wins.length) * 100) : null,
    avgLossPct: losses.length ? round((-grossLoss / losses.length) * 100) : null,
    expectancyPct: round(mean * 100, 3),
    tStat: se > 0 ? round(mean / se) : null,
    profitFactor: grossLoss > 0 ? round(grossWin / grossLoss) : null,
    totalPnlDollars: round(sum(trades.map((t) => t.ret)) * notionalDollars),
    maxDrawdownDollars: round(maxDd),
    avgDays: round(sum(trades.map((t) => t.days)) / n, 1),
    exits,
  };
}

/** Keeps trades in date order while never holding more than `maxOpen` at once. */
export function capConcurrent(trades: Trade[], maxOpen: number): Trade[] {
  const kept: Trade[] = [];
  for (const t of [...trades].sort((a, b) => a.entryDate.localeCompare(b.entryDate) || a.symbol.localeCompare(b.symbol))) {
    const open = kept.filter((k) => k.exitDate >= t.entryDate).length;
    if (open < maxOpen) kept.push(t);
  }
  return kept;
}

export type Verdict = "pass" | "weak" | "fail" | "too_few_trades";

/**
 * The gate, decided in advance. On held-back data a sleeve needs at least 30 trades,
 * a positive average after costs, and a t-stat of 2 or more to pass.
 */
export function verdict(heldBack: Stats, minTStat = 2): Verdict {
  if (heldBack.trades < 30) return "too_few_trades";
  if ((heldBack.expectancyPct ?? 0) <= 0) return "fail";
  return (heldBack.tStat ?? 0) >= minTStat ? "pass" : "weak";
}

export interface MomentumParams {
  /** Trading days of return used to rank the ETFs (126 is about six months). */
  lookbackDays: number;
  /** How many of the strongest to hold. */
  top: number;
  /** A pick is only held while its close is above this many days' average. */
  trendDays: number;
  costBps: number;
}

/**
 * Monthly rotation. On each month's last close, rank every symbol by its lookback return and
 * pick the strongest `top`; hold a pick only if it is also in an uptrend. Changes are made at the
 * next day's open. A symbol that stays picked is simply held, with no trade and no cost.
 * All symbols must share the same trading days.
 */
export function simulateMomentum(barsBySymbol: Record<string, Bar[]>, p: MomentumParams): Trade[] {
  const symbols = Object.keys(barsBySymbol).filter((s) => barsBySymbol[s].length > 0);
  if (symbols.length === 0) return [];
  const axis = barsBySymbol[symbols[0]].map((b) => b.t);
  const idx = Object.fromEntries(symbols.map((s) => [s, new Map(barsBySymbol[s].map((b, i) => [b.t, i] as const))]));
  const cost = (2 * p.costBps) / 10_000;
  const held = new Map<string, { entryDate: string; entryPrice: number; entryAxis: number }>();
  const trades: Trade[] = [];

  const close = (sym: string, date: string, price: number, at: number, reason: Trade["exitReason"]) => {
    const h = held.get(sym)!;
    trades.push({ sleeve: "momentum", symbol: sym, side: "long", entryDate: h.entryDate, entryPrice: h.entryPrice, exitDate: date, exitPrice: price, exitReason: reason, ret: price / h.entryPrice - 1 - cost, days: at - h.entryAxis + 1 });
    held.delete(sym);
  };

  for (let a = 0; a < axis.length - 1; a++) {
    if (axis[a].slice(0, 7) === axis[a + 1].slice(0, 7)) continue; // not a month end
    const ranked: { sym: string; ret: number; up: boolean }[] = [];
    for (const sym of symbols) {
      const bars = barsBySymbol[sym];
      const i = idx[sym].get(axis[a]);
      if (i === undefined || i < p.lookbackDays) continue;
      const avg = sma(bars, i, p.trendDays);
      if (avg === null) continue;
      ranked.push({ sym, ret: bars[i].c / bars[i - p.lookbackDays].c - 1, up: bars[i].c > avg });
    }
    ranked.sort((x, y) => y.ret - x.ret || x.sym.localeCompare(y.sym));
    const want = new Set(ranked.slice(0, p.top).filter((r) => r.up).map((r) => r.sym));

    const next = axis[a + 1];
    for (const sym of [...held.keys()]) {
      if (want.has(sym)) continue;
      const j = idx[sym].get(next);
      if (j !== undefined) close(sym, next, barsBySymbol[sym][j].o, a + 1, "time");
    }
    for (const sym of want) {
      if (held.has(sym)) continue;
      const j = idx[sym].get(next);
      if (j !== undefined) held.set(sym, { entryDate: next, entryPrice: barsBySymbol[sym][j].o, entryAxis: a + 1 });
    }
  }
  for (const sym of [...held.keys()]) {
    const bars = barsBySymbol[sym];
    close(sym, bars[bars.length - 1].t, bars[bars.length - 1].c, axis.length - 1, "end");
  }
  return trades.sort((x, y) => x.entryDate.localeCompare(y.entryDate));
}

export function buyAndHoldPct(bars: Bar[], from: string, to: string): number | null {
  const span = bars.filter((b) => b.t >= from && b.t <= to);
  if (span.length < 2) return null;
  return round((span[span.length - 1].c / span[0].o - 1) * 100);
}

export const DEFAULT_SIM: SimParams = {
  stopPct: RULE_PARAMS.stopPct,
  targetPct: RULE_PARAMS.targetPct,
  maxHoldDays: RULE_PARAMS.maxHoldDays,
  bounceDays: RULE_PARAMS.bounceDays,
  costBps: 5,
};
