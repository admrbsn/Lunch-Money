import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { FED_DAYS_END, fedDays } from "../src/lib/calendar";
import { buildPrompt, type Packet } from "../src/lib/claude";
import { backdropLines, fetchSeries, fmtChange, loadDrivers, saveReadings } from "../src/lib/drivers";
import { fetchCompanyNews, fetchFilings } from "../src/lib/finnhub";

const reply = (body: unknown, status = 200) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

describe("number feeds", () => {
  beforeEach(async () => {
    await env.DB.prepare("DELETE FROM drivers").run();
  });

  it("reads a FRED series and drops the days with no value", async () => {
    const rows = await fetchSeries("k", "DGS10", reply({ observations: [{ date: "2026-11-30", value: "4.12" }, { date: "2026-11-27", value: "." }, { date: "2026-11-26", value: "4.20" }] }));
    expect(rows).toEqual([{ series: "DGS10", date: "2026-11-30", value: 4.12 }, { series: "DGS10", date: "2026-11-26", value: 4.2 }]);
  });

  it("says so when FRED refuses", async () => {
    await expect(fetchSeries("k", "DGS10", reply({}, 429))).rejects.toThrow("FRED DGS10 failed with HTTP 429");
  });

  it("gives the latest reading with its date and changes, and leaves out a series with no data", async () => {
    await saveReadings(env.DB, [
      { series: "DGS10", date: "2026-11-30", value: 4.12 },
      { series: "DGS10", date: "2026-11-27", value: 4.2 },
      { series: "DCOILWTICO", date: "2026-11-30", value: 72 },
      { series: "DCOILWTICO", date: "2026-11-27", value: 75 },
    ]);
    const drivers = await loadDrivers(env.DB);
    expect(drivers.map((d) => d.id)).toEqual(["DGS10", "DCOILWTICO"]);
    expect(drivers[0].dayChange).toBeCloseTo(-0.08);
    expect(drivers[0].monthChange).toBeNull(); // two readings are not a month
    expect(drivers[0].recent).toEqual([4.2, 4.12]);
    const lines = backdropLines(drivers);
    expect(lines[0]).toBe("10-year yield: 4.12% at the close on 2026-11-30 (-0.08 on the day)");
    expect(lines[1]).toBe("Crude oil (WTI): $72.00 at the close on 2026-11-30 (-4.0% on the day)");
  });

  it("prints yield changes in points and price changes in percent", () => {
    expect(fmtChange("pct", 4.12, 0.05)).toBe("+0.05");
    expect(fmtChange("index", 18, -2.25)).toBe("-2.3");
    expect(fmtChange("usd", 110, 10)).toBe("+10.0%");
  });
});

describe("Fed days", () => {
  it("lists decision days inside the range only", () => {
    expect(fedDays("2026-12-01", "2026-12-11")).toEqual([{ date: "2026-12-09", kind: "economic", symbol: "", label: "Fed rate decision", detail: "2:00 PM Eastern, with new projections" }]);
    expect(fedDays("2026-12-10", "2026-12-20")).toEqual([]);
    expect(FED_DAYS_END >= "2027-11-17").toBe(true);
  });
});

describe("Finnhub: second news source and filings", () => {
  it("returns company headlines newest first", async () => {
    const out = await fetchCompanyNews("k", "AMD", "2026-11-29", "2026-12-01", reply([{ headline: "Older", datetime: 1 }, { headline: "Newer", datetime: 2 }, { datetime: 3 }]));
    expect(out).toEqual(["Newer", "Older"]);
  });

  it("names the filings that matter and counts insider trades", async () => {
    const out = await fetchFilings("k", "AMD", "2026-11-17", "2026-12-01", reply([
      { form: "8-K", filedDate: "2026-11-30 00:00:00" },
      { form: "4", filedDate: "2026-11-28 00:00:00" },
      { form: "4", filedDate: "2026-11-27 00:00:00" },
      { form: "424B5", filedDate: "2026-11-25 00:00:00" },
      { form: "SD", filedDate: "2026-11-20 00:00:00" },
    ]));
    expect(out).toEqual([
      "2026-11-30: 8-K (a material event: results, a deal, an executive change)",
      "2026-11-25: share or debt offering paperwork",
      "2 insider trade filings (Form 4) in this period.",
    ]);
  });

  it("says there is nothing notable, and fails loudly on a refusal", async () => {
    expect(await fetchFilings("k", "AMD", "a", "b", reply([]))).toEqual(["No notable SEC filings in the last 14 days."]);
    await expect(fetchFilings("k", "AMD", "a", "b", reply({}, 403))).rejects.toThrow("Finnhub /stock/filings failed with HTTP 403");
  });
});

describe("the prompt", () => {
  it("puts the market backdrop ahead of the candidates, and leaves it out when there is none", () => {
    const packet = { symbol: "AMD" } as Packet;
    const withIt = buildPrompt("2026-12-01", [packet], 3, ["S&P 500 (SPY): +0.4% today"]);
    expect(withIt).toContain("Market backdrop:\n- S&P 500 (SPY): +0.4% today\n\nHere are today's candidates.");
    expect(buildPrompt("2026-12-01", [packet], 3)).not.toContain("Market backdrop");
  });
});
