import { describe, expect, it } from "vitest";
import type { Bar } from "../src/lib/alpaca";
import { buyAndHoldPct, capConcurrent, simulate, stats, verdict, type SimParams, type Trade } from "../src/lib/backtest";
import { buildReport } from "../src/lib/backtest-report";
import { driverLagSignal, fadeSignal, pullbackSignal, sma } from "../src/lib/rules";

/** Bars from [open, high, low, close] rows, dated on consecutive days. */
function mk(rows: number[][], start = "2026-01-01"): Bar[] {
  const t0 = Date.parse(start);
  return rows.map(([o, h, l, c], i) => ({ t: new Date(t0 + i * 86_400_000).toISOString().slice(0, 10), o, h, l, c }));
}
const flat = (p: number) => [p, p, p, p];
const P: SimParams = { stopPct: 0.035, targetPct: 0.04, maxHoldDays: 5, bounceDays: 0, costBps: 5 };
const onDay = (n: number, side: "long" | "short" = "long") => (_: Bar[], i: number) => (i === n ? side : null);

describe("simulate", () => {
  it("enters at the next open, never on the signal day", () => {
    const bars = mk([flat(100), [102, 110, 101, 109], flat(109)]);
    const [t] = simulate("s", "X", bars, onDay(0), P);
    expect(t.entryDate).toBe("2026-01-02");
    expect(t.entryPrice).toBe(102);
  });

  it("takes no trade from a signal on the last bar", () => {
    expect(simulate("s", "X", mk([flat(100), flat(100)]), onDay(1), P)).toEqual([]);
  });

  it("exits a long at the target, minus costs", () => {
    const bars = mk([flat(100), [100, 105, 99, 104], flat(104)]);
    const [t] = simulate("s", "X", bars, onDay(0), P);
    expect(t.exitReason).toBe("target");
    expect(t.exitPrice).toBeCloseTo(104);
    expect(t.ret).toBeCloseTo(0.04 - 0.001);
  });

  it("assumes the stop hit first when a day touches both", () => {
    const bars = mk([flat(100), [100, 110, 90, 105], flat(105)]);
    const [t] = simulate("s", "X", bars, onDay(0), P);
    expect(t.exitReason).toBe("stop");
    expect(t.ret).toBeCloseTo(-0.035 - 0.001);
  });

  it("fills a gap through the stop at the worse opening price", () => {
    const bars = mk([flat(100), [100, 101, 99, 100], [90, 91, 89, 90], flat(90)]);
    const [t] = simulate("s", "X", bars, onDay(0), P);
    expect(t.exitReason).toBe("stop");
    expect(t.exitPrice).toBe(90);
    expect(t.ret).toBeCloseTo(-0.1 - 0.001);
  });

  it("exits on time at the fifth day's close", () => {
    const bars = mk([flat(100), ...Array.from({ length: 7 }, () => [100, 101, 99, 100.5])]);
    const [t] = simulate("s", "X", bars, onDay(0), P);
    expect(t.exitReason).toBe("time");
    expect(t.days).toBe(5);
    expect(t.exitDate).toBe("2026-01-06");
  });

  it("acts on a bounce at the following open", () => {
    // Close on day 2 is above its 2-day average, so the exit is day 3's open.
    const bars = mk([flat(100), [100, 100.5, 99.5, 100], [100, 101.5, 99.8, 101], [101.2, 102, 101, 101.5], flat(101.5)]);
    const [t] = simulate("s", "X", bars, onDay(0), { ...P, bounceDays: 2 });
    expect(t.exitReason).toBe("bounce");
    expect(t.exitDate).toBe("2026-01-04");
    expect(t.exitPrice).toBe(101.2);
  });

  it("mirrors everything for shorts", () => {
    const win = simulate("s", "X", mk([flat(100), [100, 101, 95, 96], flat(96)]), onDay(0, "short"), P)[0];
    expect(win.exitReason).toBe("target");
    expect(win.ret).toBeCloseTo(0.04 - 0.001);
    const lose = simulate("s", "X", mk([flat(100), [100, 104, 99, 103], flat(103)]), onDay(0, "short"), P)[0];
    expect(lose.exitReason).toBe("stop");
    expect(lose.ret).toBeCloseTo(-0.035 - 0.001);
  });

  it("marks a still-open position at the last close", () => {
    const [t] = simulate("s", "X", mk([flat(100), [100, 101, 99, 100.5], [100.5, 101, 100, 100.8]]), onDay(0), P);
    expect(t.exitReason).toBe("end");
  });

  it("holds one position per symbol at a time", () => {
    const bars = mk([flat(100), ...Array.from({ length: 12 }, () => [100, 101, 99, 100])]);
    const trades = simulate("s", "X", bars, () => "long", P);
    for (let k = 1; k < trades.length; k++) expect(trades[k].entryDate > trades[k - 1].exitDate).toBe(true);
  });
});

describe("rules", () => {
  it("averages closes", () => {
    const bars = mk([flat(1), flat(2), flat(3)]);
    expect(sma(bars, 2, 3)).toBe(2);
    expect(sma(bars, 1, 3)).toBeNull();
  });

  it("buys a 3-day dip only in an uptrend", () => {
    const up = [...Array.from({ length: 210 }, (_, i) => flat(100 + i)), flat(308), flat(307), flat(306)];
    expect(pullbackSignal(mk(up), up.length - 1)).toBe("long");
    expect(pullbackSignal(mk(up), up.length - 2)).toBeNull(); // only 2 down days so far
    const down = [...Array.from({ length: 210 }, (_, i) => flat(400 - i)), flat(189), flat(188), flat(187)];
    expect(pullbackSignal(mk(down), down.length - 1)).toBeNull(); // dip, but in a downtrend
    expect(pullbackSignal(mk(up.slice(0, 100)), 99)).toBeNull(); // not enough history
  });

  it("shorts a 3-day rally only in a downtrend", () => {
    const down = [...Array.from({ length: 210 }, (_, i) => flat(400 - i)), flat(192), flat(193), flat(194)];
    expect(fadeSignal(mk(down), down.length - 1)).toBe("short");
    const up = [...Array.from({ length: 210 }, (_, i) => flat(100 + i)), flat(311), flat(312), flat(313)];
    expect(fadeSignal(mk(up), up.length - 1)).toBeNull();
  });

  it("trades airlines against a crude move they have not answered", () => {
    const jets = mk([flat(20), flat(20), flat(20), flat(20.1)]);
    const crude = (now: number) => new Map(jets.map((b, i) => [b.t, i === 3 ? now : 100] as const));
    expect(driverLagSignal(jets, 3, crude(94))).toBe("long");
    expect(driverLagSignal(jets, 3, crude(106))).toBe("short");
    expect(driverLagSignal(jets, 3, crude(98))).toBeNull();
    const reacted = mk([flat(20), flat(20), flat(20), flat(21)]); // airlines already up 5%
    expect(driverLagSignal(reacted, 3, crude(94))).toBeNull();
    expect(driverLagSignal(jets, 3, new Map())).toBeNull();
  });
});

describe("stats and gate", () => {
  const tr = (ret: number, entryDate = "2026-01-01", exitDate = "2026-01-02"): Trade => ({ sleeve: "s", symbol: "X", side: "long", entryDate, entryPrice: 1, exitDate, exitPrice: 1, exitReason: "time", ret, days: 2 });

  it("computes the headline numbers", () => {
    const s = stats([tr(0.04), tr(0.02), tr(-0.03), tr(-0.01)], 250);
    expect(s.trades).toBe(4);
    expect(s.winRate).toBe(0.5);
    expect(s.avgWinPct).toBe(3);
    expect(s.avgLossPct).toBe(-2);
    expect(s.expectancyPct).toBe(0.5);
    expect(s.profitFactor).toBe(1.5);
    expect(s.totalPnlDollars).toBe(5);
  });

  it("measures the worst drop in running profit", () => {
    const s = stats([tr(0.04, "2026-01-01", "2026-01-02"), tr(-0.03, "2026-01-03", "2026-01-04"), tr(-0.03, "2026-01-05", "2026-01-06"), tr(0.04, "2026-01-07", "2026-01-08")], 100);
    expect(s.maxDrawdownDollars).toBe(6);
  });

  it("handles no trades", () => {
    expect(stats([], 250)).toMatchObject({ trades: 0, expectancyPct: null, totalPnlDollars: 0 });
  });

  it("applies the gate as written", () => {
    const base = stats([], 250);
    expect(verdict({ ...base, trades: 10, expectancyPct: 1, tStat: 5 })).toBe("too_few_trades");
    expect(verdict({ ...base, trades: 50, expectancyPct: -0.1, tStat: -1 })).toBe("fail");
    expect(verdict({ ...base, trades: 50, expectancyPct: 0.2, tStat: 1.2 })).toBe("weak");
    expect(verdict({ ...base, trades: 50, expectancyPct: 0.2, tStat: 2.1 })).toBe("pass");
  });

  it("never holds more than the cap", () => {
    const ts = [tr(0.01, "2026-01-01", "2026-01-05"), tr(0.01, "2026-01-02", "2026-01-06"), tr(0.01, "2026-01-03", "2026-01-04"), tr(0.01, "2026-01-07", "2026-01-08")];
    expect(capConcurrent(ts, 2).map((t) => t.entryDate)).toEqual(["2026-01-01", "2026-01-02", "2026-01-07"]);
  });

  it("measures buy and hold from first open to last close", () => {
    const bars = mk([[100, 100, 100, 101], flat(105), flat(110)]);
    expect(buyAndHoldPct(bars, "2026-01-01", "2026-01-03")).toBe(10);
    expect(buyAndHoldPct(bars, "2027-01-01", "2027-02-01")).toBeNull();
  });
});

describe("report", () => {
  it("builds from bars and splits by date", () => {
    // A long steady climb with a 3-day dip every 20 days, across the split date.
    const rows: number[][] = [];
    let p = 100;
    for (let i = 0; i < 900; i++) {
      const dip = i > 220 && i % 20 >= 17;
      const o = p;
      p = dip ? p * 0.995 : p * 1.003;
      rows.push([o, Math.max(o, p) * 1.002, Math.min(o, p) * 0.998, p]);
    }
    const bars = mk(rows, "2020-06-01");
    const all = Object.fromEntries(["JETS", "XLE", "XOP", "ITB", "KRE", "XRT", "USO"].map((s) => [s, bars]));
    const r = buildReport(all, { splitDate: "2022-01-01", notionalDollars: 250, maxOpen: 4, costBps: 5, feed: "test" });
    const pull = r.sleeves.pullback as any;
    expect(pull.inSample.trades).toBeGreaterThan(0);
    expect(pull.heldBack.trades).toBeGreaterThan(0);
    expect(["pass", "weak", "fail", "too_few_trades"]).toContain(pull.verdict);
    expect((r.sleeves.fade as any).heldBack.trades).toBe(0); // never a downtrend
    expect(r.data.bars.JETS).toBe(900);
    expect(r.benchmark.heldBackAvgPct).toBeGreaterThan(0);
  });
});

import { simulateMomentum } from "../src/lib/backtest";
import { buildReportV2 } from "../src/lib/backtest-report";
import { deepDipSignal, filteredPullbackSignal, uptrendDates } from "../src/lib/rules";

describe("version 2", () => {
  it("has no profit target when targetPct is null", () => {
    const bars = mk([flat(100), [100, 120, 99, 118], [118, 125, 117, 124], flat(124)]);
    const [t] = simulate("s", "X", bars, onDay(0), { ...P, targetPct: null, maxHoldDays: 2 });
    expect(t.exitReason).toBe("time");
    expect(t.exitPrice).toBe(124);
  });

  it("still stops out at the disaster stop", () => {
    const bars = mk([flat(100), [100, 101, 95, 96], [96, 97, 91, 92], flat(92)]);
    const [t] = simulate("s", "X", bars, onDay(0), { ...P, stopPct: 0.08, targetPct: null, maxHoldDays: 10 });
    expect(t.exitReason).toBe("stop");
    expect(t.exitPrice).toBeCloseTo(92);
    expect(t.exitDate).toBe("2026-01-03");
  });

  it("wants a real drop for a deep dip", () => {
    const base = Array.from({ length: 210 }, (_, i) => flat(100 + i));
    const shallow = mk([...base, flat(308), flat(307), flat(306)]); // down 1%
    const deep = mk([...base, flat(305), flat(300), flat(296)]); // down 4.2% from 309
    expect(deepDipSignal(shallow, shallow.length - 1)).toBeNull();
    expect(deepDipSignal(deep, deep.length - 1)).toBe("long");
  });

  it("only takes pullbacks on days the market is in an uptrend", () => {
    const up = mk([...Array.from({ length: 210 }, (_, i) => flat(100 + i)), flat(308), flat(307), flat(306)]);
    const i = up.length - 1;
    expect(filteredPullbackSignal(up, i, uptrendDates(up))).toBe("long");
    expect(filteredPullbackSignal(up, i, new Set())).toBeNull();
    const falling = mk(Array.from({ length: 210 }, (_, k) => flat(400 - k)));
    expect(uptrendDates(falling).size).toBe(0);
  });

  it("rotates into the strongest symbols at month starts and holds them", () => {
    // 420 days from 2025-01-01. FAST climbs quickest, MID slower, SLOW falls.
    const series = (rate: number) => mk(Array.from({ length: 420 }, (_, i) => flat(100 * (1 + rate) ** i)), "2025-01-01");
    const trades = simulateMomentum({ FAST: series(0.003), MID: series(0.001), SLOW: series(-0.001) }, { lookbackDays: 126, top: 2, trendDays: 200, costBps: 5 });
    expect(new Set(trades.map((t) => t.symbol))).toEqual(new Set(["FAST", "MID"]));
    expect(trades).toHaveLength(2); // bought once each and simply held
    for (const t of trades) {
      expect(t.entryDate.slice(8)).toBe("01"); // entered on the first day of a month
      expect(t.exitReason).toBe("end");
      expect(t.ret).toBeGreaterThan(0);
    }
  });

  it("holds cash instead of a top pick that is in a downtrend", () => {
    const series = (rate: number) => mk(Array.from({ length: 420 }, (_, i) => flat(100 * (1 + rate) ** i)), "2025-01-01");
    const trades = simulateMomentum({ A: series(-0.001), B: series(-0.002) }, { lookbackDays: 126, top: 2, trendDays: 200, costBps: 5 });
    expect(trades).toEqual([]);
  });

  it("builds the version 2 report", () => {
    const rows: number[][] = [];
    let p = 100;
    for (let i = 0; i < 900; i++) {
      const dip = i > 220 && i % 20 >= 17;
      const o = p;
      p = dip ? p * 0.985 : p * 1.004;
      rows.push([o, Math.max(o, p) * 1.002, Math.min(o, p) * 0.998, p]);
    }
    const bars = mk(rows, "2020-06-01");
    const all = Object.fromEntries(["JETS", "XLE", "XOP", "ITB", "KRE", "XRT", "SPY"].map((s) => [s, bars]));
    const r = buildReportV2(all, { splitDate: "2022-01-01", notionalDollars: 250, maxOpen: 4, costBps: 5, feed: "test" });
    const names = Object.keys(r.sleeves);
    expect(names).toEqual(["pullback_wide", "deep_dip", "pullback_filtered", "momentum"]);
    const a = r.sleeves.pullback_wide as any;
    expect(a.betDollars).toBe(125);
    expect(a.heldBack.trades).toBeGreaterThan(0);
    expect((r.sleeves.deep_dip as any).heldBack.trades).toBeGreaterThan(0);
    expect((r.sleeves.momentum as any).betDollars).toBe(250);
    expect(a.heldBackTimeInMarketPct).toBeGreaterThan(0);
  });
});

import { buildReportV3 } from "../src/lib/backtest-report";
import { eventGapSignal, MORE_ETFS, STOCKS } from "../src/lib/rules";

describe("version 3", () => {
  it("follows a gap that holds, in either direction", () => {
    expect(eventGapSignal(mk([flat(100), [105, 108, 104, 107]]), 1)).toBe("long");
    expect(eventGapSignal(mk([flat(100), [95, 96, 92, 93]]), 1)).toBe("short");
  });

  it("ignores gaps that fade, small gaps, and the first bar", () => {
    expect(eventGapSignal(mk([flat(100), [105, 106, 101, 102]]), 1)).toBeNull(); // gapped up, closed below its open
    expect(eventGapSignal(mk([flat(100), [95, 99, 94, 98]]), 1)).toBeNull(); // gapped down, closed above its open
    expect(eventGapSignal(mk([flat(100), [103, 106, 102, 105]]), 1)).toBeNull(); // only 3%
    expect(eventGapSignal(mk([flat(100)]), 0)).toBeNull();
  });

  it("has a fixed, duplicate-free universe", () => {
    expect(new Set(STOCKS).size).toBe(STOCKS.length);
    expect(STOCKS.length).toBeGreaterThanOrEqual(55);
    expect(new Set(MORE_ETFS).size).toBe(MORE_ETFS.length);
  });

  it("builds the version 3 report and names missing symbols", () => {
    const rows: number[][] = [];
    let p = 100;
    for (let i = 0; i < 900; i++) {
      const o = i % 40 === 20 ? p * 1.05 : p; // a 5% gap up every 40 days
      p = o * 1.002;
      rows.push([o, Math.max(o, p) * 1.002, Math.min(o, p) * 0.998, p]);
    }
    const bars = mk(rows, "2020-06-01");
    const all: Record<string, Bar[]> = { SPY: bars, DAL: bars, XLU: bars };
    const r = buildReportV3(all, { splitDate: "2022-01-01", notionalDollars: 250, maxOpen: 4, costBps: 5, feed: "test" });
    const long = r.sleeves.gap_long as any;
    expect(long.heldBack.trades).toBeGreaterThan(0);
    expect(long.betDollars).toBe(100);
    expect((r.sleeves.gap_short as any).heldBack.trades).toBe(0);
    expect(long.heldBackTradesPerYear).toBeGreaterThan(0);
    expect(r.data.missing).toContain("UAL");
    expect(r.data.missing).not.toContain("DAL");
  });
});

import { buildReportV4 } from "../src/lib/backtest-report";
import { dipShortSignal, filteredFadeSignal, trendKnownDates, uptrendDates as upDates, WATCHED as ALL_STOCKS } from "../src/lib/rules";

describe("version 4: rule C on stocks, both ways", () => {
  // 260 rising days, then three down closes: rule C's entry on the last day.
  const rising = (n: number, start = 100, step = 0.2) => {
    const out: Bar[] = [];
    const d = new Date(Date.UTC(2021, 0, 4));
    while (out.length < n) {
      if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) {
        const c = start + out.length * step;
        out.push({ t: d.toISOString().slice(0, 10), o: c, h: c + 0.3, l: c - 0.3, c });
      }
      d.setUTCDate(d.getUTCDate() + 1);
    }
    return out;
  };
  const dip = (bars: Bar[]) => {
    const b = bars.map((x) => ({ ...x }));
    const n = b.length;
    [3, 2, 1].forEach((k, j) => { const c = b[n - 4].c - (j + 1) * 0.5; Object.assign(b[n - k], { o: c, h: c + 0.3, l: c - 0.3, c }); });
    return b;
  };

  it("shorts on exactly the days rule C would buy", () => {
    const market = rising(300);
    const up = upDates(market);
    const stock = dip(rising(300));
    const i = stock.length - 1;
    expect(dipShortSignal(stock, i, up)).toBe("short");
    expect(dipShortSignal(stock, i - 5, up)).toBeNull();
    expect(dipShortSignal(stock, i, new Set())).toBeNull(); // market not in an uptrend: no signal either way
  });

  it("the mirror needs a known market downtrend, not a missing market day", () => {
    const falling = rising(300, 200, -0.2);
    const stock = falling.map((x) => ({ ...x }));
    const n = stock.length;
    [3, 2, 1].forEach((k, j) => { const c = stock[n - 4].c + (j + 1) * 0.5; Object.assign(stock[n - k], { o: c, h: c + 0.3, l: c - 0.3, c }); });
    const known = trendKnownDates(falling);
    expect(filteredFadeSignal(stock, n - 1, upDates(falling), known)).toBe("short");
    expect(filteredFadeSignal(stock, n - 1, upDates(falling), new Set())).toBeNull();
    expect(filteredFadeSignal(stock, n - 1, new Set([stock[n - 1].t]), known)).toBeNull(); // market up that day
  });

  it("builds a report with three results, each split by year, over the 151 watched stocks", () => {
    const market = rising(600);
    const all: Record<string, Bar[]> = { SPY: market };
    // The dip ends ten days before the data does, so there is a next open to trade at and room to exit.
    const base = rising(600);
    for (const s of ALL_STOCKS.slice(0, 4)) all[s] = [...dip(base.slice(0, 590)), ...base.slice(590)];
    const r = buildReportV4(all, { splitDate: "2022-01-01", notionalDollars: 250, maxOpen: 4, costBps: 5, feed: "test" });
    expect(r.version).toBe(4);
    expect(Object.keys(r.sleeves)).toEqual(["stock_dip_long", "stock_dip_short", "stock_rally_short"]);
    expect(r.data.symbols).toBe(151);
    expect(r.data.missing.length).toBe(147);
    const long = r.sleeves.stock_dip_long as { heldBack: { trades: number }; heldBackByYear: Record<string, unknown>; verdict: string };
    const short = r.sleeves.stock_dip_short as { heldBack: { trades: number } };
    expect(long.heldBack.trades).toBe(4); // one dip in each of the four stocks
    expect(short.heldBack.trades).toBe(4); // the same four days, the other way
    expect(long.verdict).toBe("too_few_trades");
    expect(Object.keys(long.heldBackByYear).length).toBeGreaterThan(0);
  });
});

import { buildReportV5 } from "../src/lib/backtest-report";
import { CANDLE_RULES } from "../src/lib/rules";

describe("version 5: candlesticks", () => {
  const rising = (n: number, start = 100, step = 0.2) => {
    const out: Bar[] = [];
    const d = new Date(Date.UTC(2021, 0, 4));
    while (out.length < n) {
      if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) {
        const c = start + out.length * step;
        out.push({ t: d.toISOString().slice(0, 10), o: c, h: c + 0.3, l: c - 0.3, c });
      }
      d.setUTCDate(d.getUTCDate() + 1);
    }
    return out;
  };
  /** Rule C's dip (six falling days, the last three of them down closes), and the last day is a hammer. */
  const hammerDip = (bars: Bar[], at: number) => {
    const b = bars.map((x) => ({ ...x }));
    const top = b[at - 6].c;
    for (let k = 5; k >= 1; k--) { const c = top - (6 - k) * 0.5; Object.assign(b[at - k], { o: c + 0.1, h: c + 0.3, l: c - 0.3, c }); }
    const c = top - 3.2;
    Object.assign(b[at], { o: c - 0.02, h: c + 0.02, l: c - 1.2, c }); // small body on top, long lower wick
    return b;
  };

  it("builds four judged results and a reference row over the 171 symbols", () => {
    const market = rising(600);
    const all: Record<string, Bar[]> = { SPY: market };
    const base = rising(600);
    for (const s of CANDLE_RULES.symbols.slice(0, 3)) all[s] = hammerDip(base, 590);
    const r = buildReportV5(all, { splitDate: "2022-01-01", notionalDollars: 250, maxOpen: 4, costBps: 5, feed: "test" });
    expect(r.version).toBe(5);
    expect(Object.keys(r.sleeves)).toEqual(["hammer", "engulfing", "candle_live", "hammer_dip", "rule_c_reference"]);
    expect(r.data.symbols).toBe(171);
    const trades = (k: string) => (r.sleeves[k] as { heldBack: { trades: number } }).heldBack.trades;
    expect(trades("hammer")).toBe(3);
    expect(trades("candle_live")).toBe(3);
    expect(trades("hammer_dip")).toBe(3);
    expect(trades("rule_c_reference")).toBe(3);
    expect((r.sleeves.rule_c_reference as { verdict: string }).verdict).toBe("info");
    expect((r.sleeves.hammer as { verdict: string }).verdict).toBe("too_few_trades");
  });
});
