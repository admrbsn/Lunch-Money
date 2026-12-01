import { describe, expect, it } from "vitest";
import { checkEntry, checkExit, killSwitchShouldTrip, tradingDaysHeld, type EntryRequest, type GuardLimits, type GuardState } from "../src/lib/guardrails";

const state: GuardState = {
  enabled: true, paused: false, killSwitchTripped: false, marketOpen: true, minutesSinceOpen: 45,
  bookEquityCents: 250_000, accountEquityCents: 250_000, weekPnlCents: 0,
  openCount: 0, openNotionalCents: 0, newTradesToday: 0,
};
const limits: GuardLimits = {
  maxOpen: 2, maxNewPerDay: 3, weeklyLossLimitCents: 6000, shortFloorEquityCents: 210_000, openDelayMinutes: 15,
  allowedSymbols: ["JETS", "XLE", "XOP", "ITB", "KRE", "XRT"],
  sleeves: { pullback: true, fade: true, driver_lag: true, earnings_drift: true, side_bet: true },
  maxPositionCents: 10_000, shortsOn: true,
};
const req: EntryRequest = { symbol: "JETS", side: "long", sleeve: "pullback", notionalCents: 10_000, dataAgeDays: 0 };
const blocked = (s: Partial<GuardState> = {}, r: Partial<EntryRequest> = {}, l: Partial<GuardLimits> = {}) =>
  checkEntry({ ...state, ...s }, { ...limits, ...l }, { ...req, ...r }).reasons.join("; ");

describe("checkEntry", () => {
  it("allows a clean entry", () => {
    expect(checkEntry(state, limits, req)).toEqual({ allowed: true, reasons: [] });
  });

  it("blocks when the bot is off, paused, or the kill switch is tripped", () => {
    expect(blocked({ enabled: false })).toMatch(/switched off/);
    expect(blocked({ paused: true })).toMatch(/paused/);
    expect(blocked({ killSwitchTripped: true })).toMatch(/kill switch/);
  });

  it("blocks outside the trading window", () => {
    expect(blocked({ marketOpen: false })).toMatch(/market is closed/);
    expect(blocked({ minutesSinceOpen: 5 })).toMatch(/first 15 minutes/);
    expect(blocked({ minutesSinceOpen: null })).toMatch(/unknown/);
  });

  it("blocks on stale or nonsense data age", () => {
    expect(blocked({}, { dataAgeDays: 3 })).toMatch(/stale/);
    expect(blocked({}, { dataAgeDays: Number.NaN })).toMatch(/stale/);
  });

  it("blocks symbols and sleeves that are not allowed", () => {
    expect(blocked({}, { symbol: "TSLA" })).toMatch(/TSLA is not an allowed symbol/);
    expect(blocked({}, {}, { sleeves: { pullback: false } })).toMatch(/sleeve pullback is switched off/);
  });

  it("blocks at the loss and count limits", () => {
    expect(blocked({ weekPnlCents: -6000 })).toMatch(/weekly loss limit/);
    expect(blocked({ openCount: 2 })).toMatch(/2 open positions/);
    expect(blocked({ newTradesToday: 3 })).toMatch(/3 trades today/);
  });

  it("blocks oversize positions and borrowed money", () => {
    expect(blocked({}, { notionalCents: 10_001 })).toMatch(/larger than the stage allows/);
    expect(blocked({ openNotionalCents: 245_000 })).toMatch(/more than the book/);
    expect(blocked({}, { notionalCents: 0 })).toMatch(/size is zero/);
  });

  it("blocks shorts under the equity floor, but not longs", () => {
    expect(blocked({ accountEquityCents: 205_000 }, { side: "short" })).toMatch(/shorting floor/);
    expect(blocked({ accountEquityCents: 205_000 }, { side: "long" })).toBe("");
  });

  it("lists every reason, not just the first", () => {
    const v = checkEntry({ ...state, paused: true, marketOpen: false }, limits, { ...req, symbol: "TSLA" });
    expect(v.reasons).toHaveLength(3);
  });
});

describe("kill switch", () => {
  it("trips at the drawdown limit and not before", () => {
    expect(killSwitchShouldTrip(220_001, 250_000, 30_000)).toBe(false);
    expect(killSwitchShouldTrip(220_000, 250_000, 30_000)).toBe(true);
    expect(killSwitchShouldTrip(240_000, 270_000, 30_000)).toBe(true);
  });
});

describe("exits", () => {
  const mon = new Date("2026-11-30T15:00:00Z");
  const long = { side: "long" as const, stopCents: 9650, targetCents: 10_400, openedAt: mon };
  const short = { side: "short" as const, stopCents: 10_300, targetCents: 9600, openedAt: mon };

  it("counts weekdays only", () => {
    expect(tradingDaysHeld(mon, new Date("2026-11-30T20:00:00Z"))).toBe(0);
    expect(tradingDaysHeld(mon, new Date("2026-12-04T15:00:00Z"))).toBe(4);
    expect(tradingDaysHeld(mon, new Date("2026-12-07T15:00:00Z"))).toBe(5);
  });

  it("exits longs at stop, target, or time", () => {
    const tue = new Date("2026-12-01T15:00:00Z");
    expect(checkExit(long, 9650, tue, 5)).toBe("stop");
    expect(checkExit(long, 10_400, tue, 5)).toBe("target");
    expect(checkExit(long, 10_000, tue, 5)).toBeNull();
    expect(checkExit(long, 10_000, new Date("2026-12-07T15:00:00Z"), 5)).toBe("time");
  });

  it("exits shorts the other way round", () => {
    const tue = new Date("2026-12-01T15:00:00Z");
    expect(checkExit(short, 10_300, tue, 5)).toBe("stop");
    expect(checkExit(short, 9600, tue, 5)).toBe("target");
    expect(checkExit(short, 10_000, tue, 5)).toBeNull();
  });

  it("makes no decision without a price", () => {
    expect(checkExit(long, 0, new Date("2026-12-20T15:00:00Z"), 5)).toBeNull();
  });
});
