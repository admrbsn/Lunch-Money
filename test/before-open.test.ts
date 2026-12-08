import { describe, expect, it } from "vitest";
import { beforeOpenLine, todayOpen } from "../src/lib/call";

describe("beforeOpenLine", () => {
  it("splits a move into before and after the open", () => {
    // Closed at 100, opened at 103, now 104: +4% today, 3 points of it before the bell.
    expect(beforeOpenLine(100, 103, 104)).toBe("Opened +3.0% from yesterday's close (overnight and pre-market trading). +1.0% since the open. About 75% of today's move came before the open.");
  });

  it("leaves out the share when the open and the day point opposite ways", () => {
    expect(beforeOpenLine(100, 102, 99)).toBe("Opened +2.0% from yesterday's close (overnight and pre-market trading). -2.9% since the open.");
  });

  it("is missing without an opening price", () => {
    expect(beforeOpenLine(100, undefined, 104)).toBeUndefined();
    expect(beforeOpenLine(undefined, 103, 104)).toBeUndefined();
  });
});

describe("todayOpen", () => {
  it("uses today's daily bar and ignores yesterday's", () => {
    // Alpaca stamps a daily bar at midnight Eastern: 05:00 UTC in winter.
    const p = { open: 103, openAt: Date.parse("2026-12-07T05:00:00Z") };
    expect(todayOpen(p, "2026-12-07")).toBe(103);
    expect(todayOpen(p, "2026-12-08")).toBeUndefined();
    expect(todayOpen({}, "2026-12-07")).toBeUndefined();
  });
});
