import { describe, expect, it } from "vitest";
import type { IntradayBar } from "../src/lib/alpaca";
import { contextFor, costPerSide, easternOffsetHours, intradayReport, runSymbol, simulateSession, toSessions, type Session, type SessionBar } from "../src/lib/intraday";

/** A regular session of 78 five-minute bars from [open, high, low, close, volume] rows. Missing rows repeat the last close. */
function session(date: string, rows: number[][]): Session {
  const bars: SessionBar[] = [];
  let last = rows[0][3];
  for (let i = 0; i < 78; i++) {
    const r = rows[i] ?? [last, last, last, last, 100];
    bars.push({ t: 0, m: i * 5, o: r[0], h: r[1], l: r[2], c: r[3], v: r[4] ?? 100 });
    last = r[3];
  }
  return { date, bars };
}
const flat = (p: number, v = 100) => [p, p, p, p, v];
const ctx = { normalRange: 0.02, normalOpenVolume: 600 };

describe("market hours", () => {
  it("knows when New York is on daylight time", () => {
    expect(easternOffsetHours(Date.parse("2026-01-15T15:00:00Z"))).toBe(-5);
    expect(easternOffsetHours(Date.parse("2026-07-15T15:00:00Z"))).toBe(-4);
    expect(easternOffsetHours(Date.parse("2026-03-08T06:59:00Z"))).toBe(-5);
    expect(easternOffsetHours(Date.parse("2026-03-08T07:00:00Z"))).toBe(-4);
    expect(easternOffsetHours(Date.parse("2026-11-01T06:00:00Z"))).toBe(-5);
  });

  it("keeps only regular-hours bars and groups them by New York day", () => {
    const bar = (iso: string): IntradayBar => ({ t: Date.parse(iso), o: 1, h: 1, l: 1, c: 1, v: 1 });
    const s = toSessions([
      bar("2026-01-15T14:25:00Z"), // 9:25 AM, pre-market
      bar("2026-01-15T14:30:00Z"), // 9:30 AM
      bar("2026-01-15T20:55:00Z"), // 3:55 PM
      bar("2026-01-15T21:00:00Z"), // 4:00 PM, after hours
      bar("2026-07-15T13:30:00Z"), // 9:30 AM in summer
    ]);
    expect(s.map((x) => [x.date, x.bars.map((b) => b.m)])).toEqual([["2026-01-15", [0, 385]], ["2026-07-15", [0]]]);
  });
});

describe("costs", () => {
  it("charges more on cheap stocks", () => {
    expect(costPerSide(12.85)).toBeCloseTo(0.000489, 5);
    expect(costPerSide(161.5)).toBeCloseTo(0.0002, 5);
  });
});

describe("G: VWAP fade", () => {
  it("buys a stretched dip once it turns, and exits at VWAP", () => {
    const rows = [...Array.from({ length: 8 }, () => flat(100)), flat(99.4), flat(98.9), [98.3, 98.6, 98.2, 98.5, 100], [98.5, 98.9, 98.4, 98.8, 100], [98.8, 99.9, 98.7, 99.8, 100]];
    const t = simulateSession("X", session("2026-01-15", rows), ctx).filter((x) => x.rule === "vwap_fade");
    expect(t).toHaveLength(1);
    expect(t[0]).toMatchObject({ side: "long", reason: "target" });
    expect(t[0].ret).toBeGreaterThan(0);
  });

  it("waits for the turn: a falling bar is not an entry", () => {
    const rows = [...Array.from({ length: 8 }, () => flat(100)), flat(99.4), flat(98.9), [98.9, 98.9, 98.4, 98.5, 100], ...Array.from({ length: 67 }, () => [98.5, 98.5, 98.4, 98.4, 100])];
    const t = simulateSession("X", session("2026-01-15", rows), ctx).filter((x) => x.rule === "vwap_fade");
    expect(t).toEqual([]);
  });

  it("stops out when the dip keeps dipping", () => {
    const rows = [...Array.from({ length: 8 }, () => flat(100)), flat(99.4), flat(98.9), [98.3, 98.6, 98.2, 98.5, 100], [98.5, 98.6, 97.0, 97.2, 100]];
    const [t] = simulateSession("X", session("2026-01-15", rows), ctx).filter((x) => x.rule === "vwap_fade");
    expect(t).toMatchObject({ side: "long", reason: "stop" });
    expect(t.ret).toBeCloseTo(-0.006 - 2 * costPerSide(98.5), 5);
  });

  it("sells a stretched pop the same way", () => {
    const rows = [...Array.from({ length: 8 }, () => flat(100)), flat(100.6), flat(101.1), [101.7, 101.8, 101.4, 101.5, 100], [101.5, 101.6, 101.1, 101.2, 100], [101.2, 101.3, 100.1, 100.2, 100]];
    const [t] = simulateSession("X", session("2026-01-15", rows), ctx).filter((x) => x.rule === "vwap_fade");
    expect(t).toMatchObject({ side: "short", reason: "target" });
    expect(t.ret).toBeGreaterThan(0);
  });

  it("takes no new trade in the first 30 minutes or the last hour", () => {
    const early = [flat(100), flat(100), [98.3, 98.6, 98.2, 98.5, 100], flat(100), flat(100), flat(100)];
    expect(simulateSession("X", session("2026-01-15", early), ctx).filter((x) => x.rule === "vwap_fade")).toEqual([]);
    const late = [...Array.from({ length: 66 }, () => flat(100)), flat(99.4), flat(98.9), [98.3, 98.6, 98.2, 98.5, 100]];
    expect(simulateSession("X", session("2026-01-15", late), ctx).filter((x) => x.rule === "vwap_fade")).toEqual([]);
  });

  it("closes whatever is still open at the last bar", () => {
    const rows = [...Array.from({ length: 8 }, () => flat(100)), flat(99.4), flat(98.9), [98.3, 98.6, 98.2, 98.5, 100], ...Array.from({ length: 67 }, () => [98.5, 98.7, 98.3, 98.6, 100])];
    const [t] = simulateSession("X", session("2026-01-15", rows), ctx).filter((x) => x.rule === "vwap_fade");
    expect(t.reason).toBe("time");
  });
});

describe("H: opening range breakout", () => {
  const busyOpen = (v: number) => [[100, 100.5, 99.5, 100, v], ...Array.from({ length: 5 }, () => [100, 100.4, 99.6, 100, v])];

  it("follows the first close above a busy opening range and holds to the close", () => {
    const rows = [...busyOpen(200), [100, 100.8, 100, 100.7, 100], ...Array.from({ length: 71 }, () => [100.7, 101.2, 100.6, 101, 100])];
    const t = simulateSession("X", session("2026-01-15", rows), ctx).filter((x) => x.rule === "orb");
    expect(t).toHaveLength(1);
    expect(t[0]).toMatchObject({ side: "long", reason: "time" });
    expect(t[0].ret).toBeGreaterThan(0);
  });

  it("stops at the middle of the range", () => {
    const rows = [...busyOpen(200), [100, 100.8, 100, 100.7, 100], [100.7, 100.8, 99.8, 99.9, 100]];
    const [t] = simulateSession("X", session("2026-01-15", rows), ctx).filter((x) => x.rule === "orb");
    expect(t).toMatchObject({ side: "long", reason: "stop" });
    expect(t.ret).toBeCloseTo(100 / 100.7 - 1 - 2 * costPerSide(100.7), 5);
  });

  it("ignores quiet opens", () => {
    const rows = [...busyOpen(100), [100, 100.8, 100, 100.7, 100]];
    expect(simulateSession("X", session("2026-01-15", rows), ctx).filter((x) => x.rule === "orb")).toEqual([]);
  });

  it("shorts a break below", () => {
    const rows = [...busyOpen(200), [100, 100, 99.2, 99.3, 100], ...Array.from({ length: 71 }, () => [99.3, 99.4, 98.8, 99, 100])];
    const [t] = simulateSession("X", session("2026-01-15", rows), ctx).filter((x) => x.rule === "orb");
    expect(t).toMatchObject({ side: "short", reason: "time" });
    expect(t.ret).toBeGreaterThan(0);
  });
});

describe("context and report", () => {
  it("needs 10 earlier days and never uses today", () => {
    const days = Array.from({ length: 11 }, (_, i) => session(`2026-01-${String(i + 1).padStart(2, "0")}`, [[100, 101, 99, 100, 100]]));
    expect(contextFor(days, 9)).toBeNull();
    const c = contextFor(days, 10)!;
    expect(c.normalRange).toBeCloseTo(0.02);
    expect(c.normalOpenVolume).toBe(600);
  });

  it("runs a symbol end to end and summarizes", () => {
    const bars: IntradayBar[] = [];
    for (let d = 0; d < 30; d++) {
      const day = Date.parse("2025-03-03T14:30:00Z") + d * 86_400_000;
      if ([0, 6].includes(new Date(day).getUTCDay())) continue;
      const off = easternOffsetHours(day) === -4 ? -3_600_000 : 0;
      for (let i = 0; i < 78; i++) {
        const dip = i >= 8 && i <= 10;
        const c = dip ? 100 - (i - 7) * 0.6 : i === 11 ? 99 : 100;
        bars.push({ t: day + off + i * 300_000, o: i === 11 ? 98.2 : c, h: Math.max(c, 100.4), l: Math.min(c, 98.1), c, v: 100 });
      }
    }
    const r = runSymbol("AAL", bars);
    expect(r.sessions).toBeGreaterThan(15);
    expect(r.heldSessions).toBeGreaterThan(0);
    const report = intradayReport([r], "test");
    expect(Object.keys(report.sleeves)).toEqual(["vwap_fade", "vwap_fade_long", "vwap_fade_short", "orb"]);
    expect((report.sleeves.vwap_fade_long as any).verdict).toBe("info");
    expect(["pass", "weak", "fail", "too_few_trades"]).toContain((report.sleeves.vwap_fade as any).verdict);
  });
});
