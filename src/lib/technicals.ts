// Textbook chart readings, by name, so Claude can cite them: moving averages and their crosses,
// RSI, Bollinger Bands, MACD, 20-day breakout levels (Donchian channel), and the 52-week range.
//
// These describe where the price sits. They are not rules and nothing here places a trade:
// in this project's own backtests, mechanical rules built on signals like these mostly failed.
// Plain arithmetic on daily closes, no AI.

import type { Bar } from "./alpaca";
import { sma } from "./rules";

const pct = (x: number) => `${x >= 0 ? "+" : ""}${(x * 100).toFixed(1)}%`;

/** Wilder's RSI over `n` days, counting today's price as the latest close. */
export function rsi(closes: number[], n = 14): number | null {
  if (closes.length < n + 1) return null;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= n; i++) {
    const d = closes[i] - closes[i - 1];
    if (d >= 0) gain += d;
    else loss -= d;
  }
  gain /= n;
  loss /= n;
  for (let i = n + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    gain = (gain * (n - 1) + Math.max(d, 0)) / n;
    loss = (loss * (n - 1) + Math.max(-d, 0)) / n;
  }
  return loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
}

function ema(values: number[], n: number): number[] {
  const k = 2 / (n + 1);
  const out = [values[0]];
  for (let i = 1; i < values.length; i++) out.push(values[i] * k + out[i - 1] * (1 - k));
  return out;
}

/**
 * `bars` are finished daily bars, oldest first, ending yesterday. `price` is the price right now.
 * Returns plain lines. A reading that needs more history than there is gets left out.
 */
export function buildTechnicals(bars: Bar[], price: number): string[] {
  const n = bars.length;
  if (n < 30 || !(price > 0)) return [];
  const last = n - 1;
  const closes = [...bars.map((b) => b.c), price];
  const out: string[] = [];

  // Moving averages and their cross.
  const a50 = sma(bars, last, 50);
  const a200 = sma(bars, last, 200);
  if (a50 !== null) out.push(`50-day moving average: price is ${pct(price / a50 - 1)} from it.`);
  if (a200 !== null) out.push(`200-day moving average: price is ${pct(price / a200 - 1)} from it.`);
  if (a50 !== null && a200 !== null) {
    let crossed: number | null = null;
    for (let back = 1; back <= 20 && last - back >= 199; back++) {
      const p50 = sma(bars, last - back, 50) as number;
      const p200 = sma(bars, last - back, 200) as number;
      if (p50 > p200 !== a50 > a200) {
        crossed = back;
        break;
      }
    }
    const state = a50 > a200 ? "above" : "below";
    out.push(
      crossed !== null
        ? `${a50 > a200 ? "Golden cross" : "Death cross"}: the 50-day average moved ${state} the 200-day within the last ${crossed} trading day${crossed === 1 ? "" : "s"}.`
        : `The 50-day average is ${state} the 200-day (${a50 > a200 ? "long-term uptrend" : "long-term downtrend"}), with no cross in the last 20 days.`,
    );
  }

  // RSI.
  const r = rsi(closes.slice(-120));
  if (r !== null) out.push(`RSI (14-day): ${Math.round(r)}${r >= 70 ? ", overbought by the usual 70 line" : r <= 30 ? ", oversold by the usual 30 line" : ", neither overbought nor oversold"}.`);

  // Bollinger Bands: 20-day average, two standard deviations either side.
  const w = bars.slice(-20).map((b) => b.c);
  const mid = w.reduce((a, b) => a + b, 0) / w.length;
  const sd = Math.sqrt(w.reduce((a, b) => a + (b - mid) ** 2, 0) / w.length);
  if (sd > 0) {
    const where = price > mid + 2 * sd ? "above the upper band" : price < mid - 2 * sd ? "below the lower band" : "inside the bands";
    out.push(`Bollinger Bands (20-day, 2 standard deviations): price is ${where}.`);
  }

  // 20-day breakout levels (Donchian channel), from highs and lows before today.
  const hi20 = Math.max(...bars.slice(-20).map((b) => b.h));
  const lo20 = Math.min(...bars.slice(-20).map((b) => b.l));
  if (price > hi20) out.push(`Breakout: price is above its 20-day high of $${hi20.toFixed(2)} (the top of the Donchian channel, a common resistance level).`);
  else if (price < lo20) out.push(`Breakdown: price is below its 20-day low of $${lo20.toFixed(2)} (the bottom of the Donchian channel, a common support level).`);
  else out.push(`20-day range: $${lo20.toFixed(2)} (support) to $${hi20.toFixed(2)} (resistance). Price is inside it.`);

  // MACD (12, 26, 9).
  if (closes.length >= 60) {
    const c = closes.slice(-150);
    const fast = ema(c, 12);
    const slow = ema(c, 26);
    const macd = c.map((_, i) => fast[i] - slow[i]);
    const signal = ema(macd, 9);
    const now = macd.at(-1)! - signal.at(-1)!;
    const before = macd.at(-2)! - signal.at(-2)!;
    out.push(
      now > 0 !== before > 0
        ? `MACD (12, 26, 9): crossed ${now > 0 ? "above" : "below"} its signal line today (${now > 0 ? "a bullish" : "a bearish"} cross in the textbook reading).`
        : `MACD (12, 26, 9): ${now > 0 ? "above" : "below"} its signal line.`,
    );
  }

  // 52-week range.
  const year = bars.slice(-252);
  const hi = Math.max(...year.map((b) => b.h));
  const lo = Math.min(...year.map((b) => b.l));
  if (price >= hi) out.push("52-week range: at a new 52-week high.");
  else if (price <= lo) out.push("52-week range: at a new 52-week low.");
  else out.push(`52-week range: ${pct(price / hi - 1)} from the high, ${pct(price / lo - 1)} from the low${year.length < 252 ? ` (only ${year.length} days of history)` : ""}.`);

  return out;
}

/**
 * Average true range over `days`, as a fraction of the last close: how far the stock typically moves in a
 * day, gaps included. Null without enough bars.
 */
export function atrPct(bars: Bar[], days = 14): number | null {
  const n = bars.length;
  if (n < days + 1) return null;
  let total = 0;
  for (let i = n - days; i < n; i++) {
    const b = bars[i], prev = bars[i - 1].c;
    total += Math.max(b.h - b.l, Math.abs(b.h - prev), Math.abs(b.l - prev));
  }
  const last = bars[n - 1].c;
  return last > 0 ? total / days / last : null;
}
