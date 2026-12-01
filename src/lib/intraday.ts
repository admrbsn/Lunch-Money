// Intraday (day-trading) rules and their backtest, on 5-minute bars.
// Written on Nov 30, 2026, before any intraday data was looked at.
//
// What these rules can and can't do: nobody knows a day's high or low until afterwards.
// G bets that a stock stretched far from its average price for the day snaps back toward it.
// H bets that a strong, busy opening move keeps going. Every position is closed by 3:55 PM.

import type { IntradayBar } from "./alpaca";
import { stats, verdict, type Trade } from "./backtest";

export const INTRADAY = {
  barMinutes: 5,
  symbols: ["AAL", "DAL", "UAL", "XOM", "CVX", "OXY", "JPM", "BAC", "AMZN", "NKE", "TGT", "HD"],
  start: "2024-01-01",
  splitDate: "2025-04-01", // trades from here on are the held-back test
  betDollars: 100,
  lookbackDays: 10, // days used for a stock's "normal" daily range and opening volume
  noEntryBeforeMin: 30, // skip the first 30 minutes
  noEntryAfterMin: 330, // no new trades after 3:00 PM

  // G. Fade a stretch from the day's average price (VWAP).
  fadeStretch: 0.4, // price is at least 0.4 of a normal day's range away from VWAP...
  // ...and the latest 5-minute bar has turned back toward it. Exit at VWAP.
  fadeStop: 0.3, // stop: 0.3 of a normal day's range beyond the entry

  // H. Opening range breakout, on busy opens only.
  openingRangeMin: 30, // the first 30 minutes set the range
  busyOpen: 1.5, // opening volume at least 1.5x its own recent average
  // Enter on the first 5-minute close outside the range. Stop at the middle of the range. Exit at the close.

  minTStat: 2.5,
} as const;

/** Trading costs per side: half a one-cent spread (at least 1 basis point) plus 1 basis point of slippage. */
export const costPerSide = (price: number) => Math.max(0.0001, 0.005 / price) + 0.0001;

function nthSundayUtc(year: number, month: number, n: number, hourUtc: number): number {
  const first = new Date(Date.UTC(year, month, 1));
  const day = 1 + ((7 - first.getUTCDay()) % 7) + (n - 1) * 7;
  return Date.UTC(year, month, day, hourUtc);
}

/** US Eastern is UTC-4 from the second Sunday of March to the first Sunday of November, else UTC-5. */
export function easternOffsetHours(ms: number): number {
  const y = new Date(ms).getUTCFullYear();
  return ms >= nthSundayUtc(y, 2, 2, 7) && ms < nthSundayUtc(y, 10, 1, 6) ? -4 : -5;
}

export interface SessionBar extends IntradayBar {
  /** Minutes since the 9:30 AM open. */
  m: number;
}

export interface Session {
  date: string;
  bars: SessionBar[];
}

/** Keeps regular-hours bars (9:30 AM to 4:00 PM Eastern) and groups them by trading day. */
export function toSessions(bars: IntradayBar[]): Session[] {
  const out: Session[] = [];
  for (const b of bars) {
    const local = new Date(b.t + easternOffsetHours(b.t) * 3_600_000);
    const m = local.getUTCHours() * 60 + local.getUTCMinutes() - 570;
    if (m < 0 || m >= 390) continue;
    const date = local.toISOString().slice(0, 10);
    if (out.length === 0 || out[out.length - 1].date !== date) out.push({ date, bars: [] });
    out[out.length - 1].bars.push({ ...b, m });
  }
  return out;
}

export interface DayContext {
  /** A normal day's high-to-low range for this stock, as a fraction of price. */
  normalRange: number;
  /** Its normal opening-range volume. */
  normalOpenVolume: number;
}

export interface IntradayTrade {
  rule: "vwap_fade" | "orb";
  symbol: string;
  side: "long" | "short";
  date: string;
  reason: "stop" | "target" | "time";
  /** Return after costs, as a fraction. */
  ret: number;
}

const openVolume = (s: Session) => s.bars.filter((b) => b.m < INTRADAY.openingRangeMin).reduce((a, b) => a + b.v, 0);
const dayRange = (s: Session) => {
  const hi = Math.max(...s.bars.map((b) => b.h));
  const lo = Math.min(...s.bars.map((b) => b.l));
  return (hi - lo) / s.bars[s.bars.length - 1].c;
};

/** What a stock's last `lookbackDays` sessions looked like, known before today's open. */
export function contextFor(sessions: Session[], i: number): DayContext | null {
  const n = INTRADAY.lookbackDays;
  if (i < n) return null;
  const prior = sessions.slice(i - n, i);
  return {
    normalRange: prior.reduce((a, s) => a + dayRange(s), 0) / n,
    normalOpenVolume: prior.reduce((a, s) => a + openVolume(s), 0) / n,
  };
}

/** Walks a position bar by bar. `targetAt` gives the exit level known before each bar, or null. */
function manage(
  bars: SessionBar[], entryIdx: number, dir: 1 | -1, stop: number, targetAt: (j: number) => number | null,
): { exit: number; reason: IntradayTrade["reason"] } {
  for (let j = entryIdx; j < bars.length; j++) {
    const b = bars[j];
    if (j > entryIdx && dir * (b.o - stop) <= 0) return { exit: b.o, reason: "stop" }; // gapped through the stop
    const target = targetAt(j);
    if (j > entryIdx && target !== null && dir * (b.o - target) >= 0) return { exit: b.o, reason: "target" };
    const worst = dir === 1 ? b.l : b.h;
    const best = dir === 1 ? b.h : b.l;
    if (dir * (worst - stop) <= 0) return { exit: stop, reason: "stop" }; // stop first when a bar touches both
    if (target !== null && dir * (best - target) >= 0) return { exit: target, reason: "target" };
  }
  return { exit: bars[bars.length - 1].c, reason: "time" };
}

/** Runs both rules over one trading day of one stock. */
export function simulateSession(symbol: string, s: Session, ctx: DayContext): IntradayTrade[] {
  const bars = s.bars;
  const trades: IntradayTrade[] = [];
  if (bars.length < 40 || !(ctx.normalRange > 0)) return trades; // half days and broken data are skipped

  // VWAP as known at the close of each bar.
  const vwap: number[] = [];
  let pv = 0, vol = 0;
  for (const b of bars) {
    pv += ((b.h + b.l + b.c) / 3) * b.v;
    vol += b.v;
    vwap.push(vol > 0 ? pv / vol : b.c);
  }
  const record = (rule: IntradayTrade["rule"], dir: 1 | -1, entry: number, r: { exit: number; reason: IntradayTrade["reason"] }) =>
    trades.push({ rule, symbol, side: dir === 1 ? "long" : "short", date: s.date, reason: r.reason, ret: dir * (r.exit / entry - 1) - 2 * costPerSide(entry) });
  const mayEnter = (b: SessionBar) => b.m >= INTRADAY.noEntryBeforeMin && b.m < INTRADAY.noEntryAfterMin;

  // G. One fade per direction per day.
  const done = { long: false, short: false };
  for (let i = 0; i < bars.length - 1; i++) {
    const b = bars[i];
    if (!mayEnter(b)) continue;
    const stretch = b.c / vwap[i] - 1;
    const dir: 1 | -1 | 0 =
      stretch <= -INTRADAY.fadeStretch * ctx.normalRange && b.c > b.o && !done.long ? 1
      : stretch >= INTRADAY.fadeStretch * ctx.normalRange && b.c < b.o && !done.short ? -1
      : 0;
    if (dir === 0) continue;
    done[dir === 1 ? "long" : "short"] = true;
    const entry = bars[i + 1].o;
    const stop = entry * (1 - dir * INTRADAY.fadeStop * ctx.normalRange);
    record("vwap_fade", dir, entry, manage(bars, i + 1, dir, stop, (j) => vwap[j - 1]));
  }

  // H. One breakout per day, only when the open was busy.
  const opening = bars.filter((b) => b.m < INTRADAY.openingRangeMin);
  if (opening.length > 0 && ctx.normalOpenVolume > 0 && opening.reduce((a, b) => a + b.v, 0) >= INTRADAY.busyOpen * ctx.normalOpenVolume) {
    const hi = Math.max(...opening.map((b) => b.h));
    const lo = Math.min(...opening.map((b) => b.l));
    for (let i = 0; i < bars.length - 1; i++) {
      const b = bars[i];
      if (!mayEnter(b)) continue;
      const dir: 1 | -1 | 0 = b.c > hi ? 1 : b.c < lo ? -1 : 0;
      if (dir === 0) continue;
      const entry = bars[i + 1].o;
      const stop = (hi + lo) / 2;
      if (dir * (entry - stop) > 0) record("orb", dir, entry, manage(bars, i + 1, dir, stop, () => null));
      break;
    }
  }
  return trades;
}

export interface SymbolResult {
  symbol: string;
  sessions: number;
  heldSessions: number;
  firstDate: string | null;
  lastDate: string | null;
  trades: IntradayTrade[];
}

export function runSymbol(symbol: string, bars: IntradayBar[]): SymbolResult {
  const sessions = toSessions(bars);
  const trades: IntradayTrade[] = [];
  for (let i = 0; i < sessions.length; i++) {
    const ctx = contextFor(sessions, i);
    if (ctx) trades.push(...simulateSession(symbol, sessions[i], ctx));
  }
  return {
    symbol,
    sessions: sessions.length,
    heldSessions: sessions.filter((s) => s.date >= INTRADAY.splitDate).length,
    firstDate: sessions[0]?.date ?? null,
    lastDate: sessions[sessions.length - 1]?.date ?? null,
    trades,
  };
}

const round = (x: number, dp = 2) => Math.round(x * 10 ** dp) / 10 ** dp;

/** Builds the report from every symbol's trades, in the same shape as the daily backtests. */
export function intradayReport(parts: SymbolResult[], feed: string) {
  const all = parts.flatMap((p) => p.trades);
  const heldDays = Math.max(1, ...parts.map((p) => p.heldSessions));
  const heldYears = heldDays / 252;
  const asTrade = (t: IntradayTrade): Trade => ({ sleeve: t.rule, symbol: t.symbol, side: t.side, entryDate: t.date, entryPrice: 1, exitDate: t.date, exitPrice: 1, exitReason: t.reason, ret: t.ret, days: 1 });

  const groups: Record<string, { label: string; change: string; judged: boolean; pick: (t: IntradayTrade) => boolean }> = {
    vwap_fade: { label: "G. Fade a stretch from the day's average price", change: "After 10:00 AM, when a stock is at least 0.4 of its normal daily range away from VWAP and the latest 5-minute bar turns back, trade toward VWAP. Exit at VWAP, at the stop, or at 3:55 PM.", judged: true, pick: (t) => t.rule === "vwap_fade" },
    vwap_fade_long: { label: "G, buying dips only", change: "The long half of G.", judged: false, pick: (t) => t.rule === "vwap_fade" && t.side === "long" },
    vwap_fade_short: { label: "G, selling pops only", change: "The short half of G.", judged: false, pick: (t) => t.rule === "vwap_fade" && t.side === "short" },
    orb: { label: "H. Opening range breakout on busy opens", change: "When the first 30 minutes trade 1.5x normal volume, follow the first 5-minute close outside that range. Stop at the middle of the range. Exit at 3:55 PM.", judged: true, pick: (t) => t.rule === "orb" },
  };

  const sleeves: Record<string, unknown> = {};
  for (const [name, g] of Object.entries(groups)) {
    const mine = all.filter(g.pick);
    const inSample = mine.filter((t) => t.date < INTRADAY.splitDate).map(asTrade);
    const heldBack = mine.filter((t) => t.date >= INTRADAY.splitDate).map(asTrade);
    const held = stats(heldBack, INTRADAY.betDollars);
    const bySymbol: Record<string, { trades: number; expectancyPct: number | null }> = {};
    for (const sym of new Set(heldBack.map((t) => t.symbol))) {
      const s = stats(heldBack.filter((t) => t.symbol === sym), INTRADAY.betDollars);
      bySymbol[sym] = { trades: s.trades, expectancyPct: s.expectancyPct };
    }
    sleeves[name] = {
      label: g.label,
      change: g.change,
      betDollars: INTRADAY.betDollars,
      verdict: g.judged ? verdict(held, INTRADAY.minTStat) : "info",
      inSample: stats(inSample, INTRADAY.betDollars),
      heldBack: held,
      heldBackBySymbol: bySymbol,
      heldBackDollarsPerYear: round(held.totalPnlDollars / heldYears),
      paceNote: `about ${round(held.trades / heldDays, 1)} trades a day across ${parts.length} stocks`,
    };
  }

  const dates = parts.flatMap((p) => [p.firstDate, p.lastDate]).filter((d): d is string => d !== null).sort();
  return {
    generatedAt: new Date().toISOString(),
    version: "intraday",
    rules: INTRADAY,
    options: { splitDate: INTRADAY.splitDate, notionalDollars: INTRADAY.betDollars, costBps: "1 to 5" },
    data: { feed, from: dates[0] ?? null, to: dates[dates.length - 1] ?? null, symbols: parts.length, sessions: Object.fromEntries(parts.map((p) => [p.symbol, p.sessions])) },
    sleeves,
    gate: `A rule passes with 30+ held-back trades, a positive average after costs, and a t-stat of ${INTRADAY.minTStat} or more. G and H are judged; the long and short halves of G are shown for information.`,
    caveats: [
      "Costs assume a one-cent spread and 1 basis point of slippage per side. Day trading lives or dies on this number, and real fills are often worse.",
      "Fills assume the next 5-minute bar's opening price, and that a stop fills exactly at its level. Fast markets are less kind.",
      "The free data plan's live prices come from one small exchange. Trading this live would likely need the $99 a month data plan.",
      "Shorts assume shares can always be borrowed.",
      "Twelve stocks over under three years. The held-back period is about 20 months.",
    ],
  };
}
