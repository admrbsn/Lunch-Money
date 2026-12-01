// "How has it behaved before?" Plain arithmetic on daily prices, no AI.
// Given a stock's history and today's move, find the past days that looked like today
// and report what the stock did next. This is the evidence Claude gets, and it is also
// useful on its own.

import type { Bar } from "./alpaca";
import { sma } from "./rules";

export interface Horizon {
  days: number;
  /** Average return from the close of the similar day, in percent. */
  avgPct: number;
  /** Share of cases that were higher, 0 to 100. */
  upPct: number;
  n: number;
}

export interface History {
  /** Today's move against yesterday's close, in percent. */
  movePct: number;
  /** A typical day's move for this stock (average absolute daily move, last 60 days), in percent. */
  normalMovePct: number;
  /** Today's move in units of a normal day. 3 means three times a normal day. */
  moveSize: number;
  /** Past moves had to be at least this big, same direction, to count as similar. Percent. */
  thresholdPct: number;
  similarDays: number;
  after: Horizon[];
  /** The stock's average 5-day return over the whole window, for comparison. Percent. */
  baseline5dPct: number;
  recent: { date: string; movePct: number; next5dPct: number | null }[];
  above50d: boolean | null;
  above200d: boolean | null;
  /** How far the last close sits below the highest close of the past year. Percent, 0 = at the high. */
  offHighPct: number;
  barsUsed: number;
}

const pct = (x: number) => Math.round(x * 10_000) / 100;

/**
 * `bars` are finished daily bars, oldest first, ending yesterday. `price` is the price right now.
 * Returns null when there is too little history to say anything.
 */
export function buildHistory(bars: Bar[], price: number): History | null {
  const n = bars.length;
  if (n < 80 || !(price > 0)) return null;
  const last = n - 1;
  const move = price / bars[last].c - 1;

  const daily: number[] = [0];
  for (let i = 1; i < n; i++) daily.push(bars[i].c / bars[i - 1].c - 1);
  const recentAbs = daily.slice(-60).map(Math.abs);
  const normal = recentAbs.reduce((a, b) => a + b, 0) / recentAbs.length || 0.0001;

  // "Similar" = same direction, at least 70% as large as today's, and never less than 1.5%.
  const threshold = Math.max(0.015, Math.abs(move) * 0.7);
  const dir = move >= 0 ? 1 : -1;
  const hits: number[] = [];
  for (let i = 1; i < n; i++) if (dir * daily[i] >= threshold) hits.push(i);

  const after: Horizon[] = [1, 3, 5].map((days) => {
    const rets = hits.filter((i) => i + days <= last).map((i) => bars[i + days].c / bars[i].c - 1);
    const avg = rets.length ? rets.reduce((a, b) => a + b, 0) / rets.length : 0;
    return { days, avgPct: pct(avg), upPct: rets.length ? Math.round((rets.filter((r) => r > 0).length / rets.length) * 100) : 0, n: rets.length };
  });

  let base = 0;
  let baseN = 0;
  for (let i = 0; i + 5 <= last; i++) {
    base += bars[i + 5].c / bars[i].c - 1;
    baseN++;
  }

  const yearHigh = Math.max(...bars.slice(-252).map((b) => b.c));
  const avg50 = sma(bars, last, 50);
  const avg200 = sma(bars, last, 200);

  return {
    movePct: pct(move),
    normalMovePct: pct(normal),
    moveSize: Math.round((Math.abs(move) / normal) * 10) / 10,
    thresholdPct: pct(threshold),
    similarDays: hits.length,
    after,
    baseline5dPct: pct(baseN ? base / baseN : 0),
    recent: hits.slice(-3).reverse().map((i) => ({ date: bars[i].t, movePct: pct(daily[i]), next5dPct: i + 5 <= last ? pct(bars[i + 5].c / bars[i].c - 1) : null })),
    above50d: avg50 === null ? null : bars[last].c > avg50,
    above200d: avg200 === null ? null : bars[last].c > avg200,
    offHighPct: pct(1 - bars[last].c / yearHigh),
    barsUsed: n,
  };
}

/** Return from `priceAtCall` to the close `offset` trading days after `forDate` (0 = that day's close). Null until that bar exists. */
export function forwardReturn(bars: Bar[], forDate: string, priceAtCall: number, offset: number): number | null {
  const i = bars.findIndex((b) => b.t >= forDate);
  if (i < 0 || bars[i].t !== forDate || i + offset >= bars.length || !(priceAtCall > 0)) return null;
  return Math.round((bars[i + offset].c / priceAtCall - 1) * 100_000) / 100_000;
}
