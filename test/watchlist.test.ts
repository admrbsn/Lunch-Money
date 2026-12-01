import { describe, expect, it } from "vitest";
import watchlist from "../config/watchlist.json";
import { matchHeadline, type Watchlist } from "../src/lib/watchlist";

const list = watchlist as unknown as Watchlist;
const groups = (h: string) => matchHeadline(h, list).map((m) => `${m.group}:${m.tier}`);

describe("matchHeadline", () => {
  it("alerts on a standalone phrase", () => {
    const m = matchHeadline("OPEC+ delegates signal no change to output ahead of Thursday meeting", list);
    expect(m[0]).toMatchObject({ group: "oil", tier: "alert" });
  });

  it("needs sector context for ordinary phrases", () => {
    expect(groups("Hollywood writers call a strike vote")).toEqual([]);
    expect(groups("United Airlines pilots call a strike vote")).toContain("airlines:alert");
  });

  it("carries the usual first reaction", () => {
    const m = matchHeadline("Saudi Arabia announces surprise oil production cut", list);
    expect(m[0].bias).toMatchObject({ XLE: "up", JETS: "down" });
  });

  it("drops muted chatter", () => {
    expect(groups("Analyst raises price target on Delta Air Lines after ground stop")).toEqual([]);
  });

  it("matches whole phrases only", () => {
    expect(groups("Airline striker scores twice in charity match")).toEqual([]);
  });

  it("matches tickers in capitals only", () => {
    expect(groups("Stores report low foot traffic")).toContain("consumer:brief");
    expect(groups("Why HD is on the move: raises guidance")).toContain("consumer:alert");
    expect(groups("An hd camera maker raises guidance")).toEqual([]);
  });

  it("requires extra context where a rule asks for it", () => {
    expect(groups("Hurricane threatens oil platforms in the Gulf")).toContain("oil:alert");
    expect(groups("Hurricane season outlook raises oil demand questions in Asia")).not.toContain("oil:alert");
  });

  it("sends data words to the brief, not to alerts", () => {
    expect(groups("Housing starts rise as mortgage rates ease")).toEqual(["rates:brief", "rates:brief"]);
  });

  it("ignores unrelated headlines", () => {
    expect(groups("Local bakery wins award for best sourdough")).toEqual([]);
  });
});
