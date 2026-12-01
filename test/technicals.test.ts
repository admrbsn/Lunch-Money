import { describe, expect, it } from "vitest";
import type { Bar } from "../src/lib/alpaca";
import { buildTechnicals, rsi } from "../src/lib/technicals";

function series(closes: number[]): Bar[] {
  const d = new Date(Date.UTC(2025, 0, 1));
  return closes.map((c) => {
    d.setUTCDate(d.getUTCDate() + 1);
    return { t: d.toISOString().slice(0, 10), o: c, h: c * 1.005, l: c * 0.995, c };
  });
}
const find = (lines: string[], start: string) => lines.find((l) => l.startsWith(start)) ?? "";

describe("chart readings", () => {
  it("computes RSI: all gains is 100, all losses is 0, and a mix sits between", () => {
    expect(rsi(Array.from({ length: 30 }, (_, i) => 100 + i))).toBe(100);
    expect(rsi(Array.from({ length: 30 }, (_, i) => 100 - i))).toBe(0);
    const mixed = rsi(Array.from({ length: 40 }, (_, i) => 100 + (i % 2 ? 1 : -1)))!;
    expect(mixed).toBeGreaterThan(40);
    expect(mixed).toBeLessThan(60);
    expect(rsi([1, 2, 3])).toBeNull();
  });

  it("reads a steady climb as an uptrend, overbought, and breaking out", () => {
    const up = buildTechnicals(series(Array.from({ length: 300 }, (_, i) => 100 + i * 0.5)), 256);
    expect(find(up, "50-day moving average")).toContain("+");
    expect(find(up, "The 50-day average")).toContain("above the 200-day (long-term uptrend)");
    expect(find(up, "RSI")).toContain("overbought by the usual 70 line");
    expect(find(up, "Breakout")).toContain("above its 20-day high");
    expect(find(up, "52-week range")).toBe("52-week range: at a new 52-week high.");
  });

  it("reads a sharp drop as oversold, below the lower band, and breaking down", () => {
    const flat = Array.from({ length: 300 }, (_, i) => 100 + (i % 2 ? 0.3 : -0.3));
    const down = buildTechnicals(series(flat), 90);
    expect(find(down, "RSI")).toContain("oversold by the usual 30 line");
    expect(find(down, "Bollinger Bands")).toContain("below the lower band");
    expect(find(down, "Breakdown")).toContain("below its 20-day low");
    expect(find(down, "MACD")).toContain("below");
  });

  it("names a golden cross when the 50-day moves above the 200-day", () => {
    // A long decline, then a strong recovery: find the day the averages cross and stop just after it.
    const closes = [...Array.from({ length: 260 }, (_, i) => 200 - i * 0.3), ...Array.from({ length: 200 }, (_, i) => 122 + i * 1.2)];
    let hit = "";
    for (let end = 300; end <= closes.length && !hit; end++) hit = find(buildTechnicals(series(closes.slice(0, end)), closes[end - 1]), "Golden cross");
    expect(hit).toContain("the 50-day average moved above the 200-day within the last");
  });

  it("leaves out what it cannot compute, and says nothing on too little history", () => {
    const short = buildTechnicals(series(Array.from({ length: 60 }, () => 100)), 100);
    expect(find(short, "200-day moving average")).toBe("");
    expect(find(short, "52-week range")).toContain("only 60 days of history");
    expect(buildTechnicals(series([100, 101]), 100)).toEqual([]);
  });
});
