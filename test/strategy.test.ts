import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import type { Bar } from "../src/lib/alpaca";
import { recordLines, sizeForStop } from "../src/lib/call";
import { fetchEarningsSurprises } from "../src/lib/finnhub";
import { atrPct } from "../src/lib/technicals";

describe("volatility-aware stops for news bets", () => {
  it("measures a stock's typical daily range", () => {
    const bars: Bar[] = Array.from({ length: 20 }, (_, i) => ({ t: `d${i}`, o: 100, h: 102, l: 98, c: 100 }));
    expect(atrPct(bars)).toBeCloseTo(0.04);
    expect(atrPct(bars.slice(0, 10))).toBeNull();
  });

  it("keeps Claude's stop and a full bet for a calm stock", () => {
    expect(sizeForStop(0.04, 0.015)).toEqual({ stopPct: 0.04, betScale: 1, atr: 0.015 });
  });

  it("widens the stop for a stock that swings, and shrinks the bet so a stop-out still costs about $5", () => {
    // A stock that moves 4% a day: a 3% stop would trip on noise. Stop goes to 6%, bet to 83%.
    const r = sizeForStop(0.03, 0.04);
    expect(r.stopPct).toBeCloseTo(0.06);
    expect(r.betScale).toBeCloseTo(0.833, 3);
    expect(r.stopPct * r.betScale).toBeCloseTo(0.05);
  });

  it("never sets a stop wider than 8%", () => {
    const r = sizeForStop(0.05, 0.1);
    expect(r.stopPct).toBe(0.08);
    expect(r.betScale).toBeCloseTo(0.625);
  });
});

describe("Claude's own record", () => {
  beforeEach(async () => {
    await env.DB.batch([env.DB.prepare("DELETE FROM calls"), env.DB.prepare("DELETE FROM trades")]);
  });
  const view = (symbol: string, picked: number, expected: string, ret: number) =>
    env.DB.prepare("INSERT INTO calls (for_date, symbol, look, picked, verdict, expected, confidence, reason, ret_3d, price_cents, created_at) VALUES ('2026-12-01', ?, 0, ?, ?, ?, 3, 'r', ?, 10000, '2026-12-01')").bind(symbol, picked, picked ? "buy" : "pass", expected, ret).run();

  it("stays quiet until there are 5 graded views", async () => {
    for (const s of ["A", "B", "C", "D"]) await view(s, 0, "up", 0.01);
    expect(await recordLines(env.DB, "paper")).toEqual([]);
  });

  it("tells Claude its hit rate, picks against passes, and its latest bets", async () => {
    await view("A", 1, "up", 0.04);
    await view("B", 1, "up", -0.02);
    await view("C", 0, "down", 0.01);
    await view("D", 0, "up", 0.02);
    await view("E", 0, "down", -0.03);
    await env.DB.prepare("INSERT INTO trades (mode, shadow, sleeve, symbol, side, qty, entry_cents, exit_cents, exit_reason, pnl_cents, status, created_at, closed_at) VALUES ('paper', 0, 'news_bet', 'AMD', 'long', 1, 10000, 9470, 'stop', -530, 'closed', '2026-12-04', '2026-12-07')").run();
    const lines = await recordLines(env.DB, "paper");
    expect(lines[0]).toBe("Your record: your up-or-down calls were right 3 of 5 times, judged 3 trading days later.");
    expect(lines[1]).toBe("Your record: the 2 stocks you picked moved +1.0% on average in your direction over 3 days; the ones you passed on moved +0.0%.");
    expect(lines[2]).toBe("Your record: latest news bets: AMD long, stopped out, -5.3%.");
  });
});

describe("earnings surprises", () => {
  it("turns Finnhub's earnings history into plain lines", async () => {
    const body = [
      { period: "2026-09-30", actual: 1.1, estimate: 0.98, surprisePercent: 12.24 },
      { period: "2026-06-30", actual: 0.9, estimate: 0.95, surprisePercent: -5.26 },
    ];
    const fetchFn = (async () => new Response(JSON.stringify(body), { status: 200 })) as unknown as typeof fetch;
    expect(await fetchEarningsSurprises("k", "X", fetchFn)).toEqual([
      "Quarter ending 2026-09-30: earnings per share 1.10 vs 0.98 expected, beat by 12.2%.",
      "Quarter ending 2026-06-30: earnings per share 0.90 vs 0.95 expected, missed by 5.3%.",
    ]);
  });
});
