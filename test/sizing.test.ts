import { describe, expect, it } from "vitest";
import { RAMP } from "../src/lib/ramp";
import { sizeBet } from "../src/lib/sizing";

describe("sizeBet", () => {
  it("caps a long at the stage's position size", () => {
    // $4 risk at a 3.5% stop would allow about $114, but stage 1 caps a bet at $100.
    const r = sizeBet({ priceCents: 2500, stopPct: 0.035, side: "long", stage: RAMP[1] });
    expect(r.qty).toBe(4);
    expect(r.notionalCents).toBe(10_000);
    expect(r.riskCents).toBe(350);
  });

  it("sizes by risk when the stop is wide", () => {
    // $4 risk at an 8% stop is a $50 position.
    const r = sizeBet({ priceCents: 2500, stopPct: 0.08, side: "long", stage: RAMP[1] });
    expect(r.notionalCents).toBe(5000);
    expect(r.riskCents).toBe(400);
  });

  it("uses fractional shares for longs", () => {
    const r = sizeBet({ priceCents: 13_000, stopPct: 0.035, side: "long", stage: RAMP[1] });
    expect(r.qty).toBe(0.769);
    expect(r.notionalCents).toBeLessThanOrEqual(10_000);
  });

  it("uses whole shares for shorts", () => {
    const r = sizeBet({ priceCents: 6000, stopPct: 0.03, side: "short", stage: RAMP[1] });
    expect(r.qty).toBe(1);
    expect(r.notionalCents).toBe(6000);
  });

  it("refuses a short when one share is too big for the stage", () => {
    const r = sizeBet({ priceCents: 13_000, stopPct: 0.03, side: "short", stage: RAMP[1] });
    expect(r.qty).toBe(0);
    expect(r.reason).toMatch(/whole share/);
  });

  it("halves the size for half-size sleeves", () => {
    const r = sizeBet({ priceCents: 2500, stopPct: 0.035, side: "long", stage: RAMP[3], sizeFactor: 0.5 });
    expect(r.notionalCents).toBe(12_500);
  });

  it("never risks more than the stage allows", () => {
    for (const stage of Object.values(RAMP)) {
      for (const stopPct of [0.01, 0.03, 0.05, 0.1]) {
        const r = sizeBet({ priceCents: 4321, stopPct, side: "long", stage });
        expect(r.riskCents).toBeLessThanOrEqual(stage.riskCents);
        expect(r.notionalCents).toBeLessThanOrEqual(stage.positionCents);
      }
    }
  });

  it("returns no size for bad inputs", () => {
    expect(sizeBet({ priceCents: 0, stopPct: 0.03, side: "long", stage: RAMP[1] }).qty).toBe(0);
    expect(sizeBet({ priceCents: 2500, stopPct: 0, side: "long", stage: RAMP[1] }).qty).toBe(0);
    expect(sizeBet({ priceCents: 2500, stopPct: 0.9, side: "long", stage: RAMP[1] }).qty).toBe(0);
  });
});
