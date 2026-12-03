import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import type { AlpacaOrder, Bar, OrderRequest } from "../src/lib/alpaca";
import { runDailyCall, type CallCtx } from "../src/lib/call";
import { calendarFor, fetchEarnings, fetchEconomic, saveCalendar } from "../src/lib/calendar";
import { costCents, parseCall, type ClaudeResult, type Packet } from "../src/lib/claude";
import { getSettings } from "../src/lib/db";
import { buildHistory, forwardReturn } from "../src/lib/history";

// Tuesday Dec 1, 2026, 9:50 AM Eastern.
const T0 = Date.UTC(2026, 11, 1, 14, 50);
const min = (n: number) => new Date(T0 + n * 60_000);

/** Weekday bars ending on `last`. `closes` gives the final closes; earlier ones are flat at 100. */
function bars(last: string, closes: number[], n = 300): Bar[] {
  const out: Bar[] = [];
  const d = new Date(`${last}T00:00:00Z`);
  while (out.length < n) {
    if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) out.unshift({ t: d.toISOString().slice(0, 10), o: 100, h: 100, l: 100, c: 100 });
    d.setUTCDate(d.getUTCDate() - 1);
  }
  closes.forEach((c, k) => (out[n - closes.length + k].c = c));
  return out;
}

describe("history: how it behaved before", () => {
  // Two earlier +5% days. After the first the stock gave it all back; after the second it kept going.
  const b = bars("2026-11-30", [100, 105, 100, 100, 100, 100, 100, 105, 106, 107, 108, 109, 110, 110]);

  it("finds past days like today and reports what came next", () => {
    const h = buildHistory(b, 115.5)!; // +5% on a 110 close
    expect(h.movePct).toBe(5);
    expect(h.thresholdPct).toBe(3.5);
    expect(h.similarDays).toBe(2);
    const five = h.after.find((a) => a.days === 5)!;
    expect(five.n).toBe(2);
    expect(five.upPct).toBe(50);
    expect(h.recent[0].movePct).toBe(5);
    expect(h.above200d).toBe(true);
  });

  it("looks at down days when today is down", () => {
    const h = buildHistory(b, 104.5)!; // -5%
    expect(h.movePct).toBe(-5);
    expect(h.similarDays).toBe(1); // only the 105 -> 100 day
  });

  it("says nothing when there is too little history", () => {
    expect(buildHistory(b.slice(-50), 110)).toBeNull();
  });

  it("measures forward returns from the call price, and waits for bars that do not exist yet", () => {
    const g = bars("2026-12-08", [100, 102, 103, 104, 105, 110], 30); // Dec 1 close 100 ... Dec 8 close 110
    expect(forwardReturn(g, "2026-12-01", 100, 0)).toBe(0);
    expect(forwardReturn(g, "2026-12-01", 100, 1)).toBe(0.02);
    expect(forwardReturn(g, "2026-12-01", 100, 5)).toBe(0.1);
    expect(forwardReturn(g, "2026-12-07", 100, 3)).toBeNull();
  });
});

describe("reading Claude's answer", () => {
  const ok = { market_read: "Oil is the story.", candidates: [{ symbol: "XOM", verdict: "buy", expected: "up", confidence: 4, reason: "r" }, { symbol: "DAL", verdict: "pass", expected: "down", confidence: 2, reason: "r" }], picks: [{ symbol: "XOM", hold_days: 3, thesis: "t", wrong_if: "w" }] };

  it("accepts a clean answer", () => {
    const c = parseCall(ok, ["XOM", "DAL"]);
    expect(c.picks).toEqual([{ symbol: "XOM", side: "long", targetPct: 0.04, stopPct: 0.05, holdDays: 3, thesis: "t", wrongIf: "w" }]); // no plan given: the defaults
    expect(c.candidates.map((v) => v.verdict)).toEqual(["buy", "pass"]);
  });

  it("turns anything off into no bet", () => {
    const pickOf = (symbol: string) => [{ symbol, hold_days: 3, thesis: "t", wrong_if: "w" }];
    expect(parseCall({ ...ok, picks: pickOf("TSLA") }, ["XOM", "DAL"]).picks).toEqual([]); // not a candidate
    expect(parseCall({ ...ok, picks: pickOf("DAL") }, ["XOM", "DAL"]).picks).toEqual([]); // marked pass
    expect(parseCall({ ...ok, candidates: [{ ...ok.candidates[0], expected: "down" }] }, ["XOM"]).picks).toEqual([]); // buy but expects down
    expect(parseCall(null, ["XOM"]).picks).toEqual([]);
    expect(parseCall("garbage", ["XOM"]).candidates).toEqual([{ symbol: "XOM", verdict: "pass", expected: "unclear", confidence: 1, reason: "No view given." }]);
  });

  it("never takes more picks than the daily limit, and ignores repeats", () => {
    const both = { ...ok, candidates: ok.candidates.map((c) => ({ ...c, verdict: "buy", expected: "up", confidence: 4 })), picks: [...ok.picks, ...ok.picks, { symbol: "DAL", hold_days: 1, thesis: "t", wrong_if: "w" }] };
    expect(parseCall(both, ["XOM", "DAL"], 1).picks.map((p) => p.symbol)).toEqual(["XOM"]);
    expect(parseCall(both, ["XOM", "DAL"], 3).picks.map((p) => p.symbol)).toEqual(["XOM", "DAL"]);
    expect(parseCall(both, ["XOM", "DAL"], 1).candidates.find((c) => c.symbol === "DAL")!.verdict).toBe("pass");
  });

  it("reads the exit plan and keeps it inside its bounds", () => {
    const plan = (target_pct: unknown, stop_pct: unknown) => parseCall({ ...ok, picks: [{ ...ok.picks[0], target_pct, stop_pct }] }, ["XOM", "DAL"]).picks[0];
    expect(plan(3.5, 2.5)).toMatchObject({ targetPct: 0.035, stopPct: 0.025 });
    expect(plan(40, 12)).toMatchObject({ targetPct: 0.15, stopPct: 0.05 }); // never a stop looser than 5%
    expect(plan(0.2, 0.5)).toMatchObject({ targetPct: 0.01, stopPct: 0.015 });
    expect(plan("soon", null)).toMatchObject({ targetPct: 0.04, stopPct: 0.05 });
  });

  it("does not bet on a weak view: a pick needs confidence 3 or more", () => {
    const at = (confidence: number) => parseCall({ ...ok, candidates: ok.candidates.map((c) => (c.symbol === "XOM" ? { ...c, confidence } : c)) }, ["XOM", "DAL"], 3);
    expect(at(2).picks).toEqual([]);
    expect(at(2).candidates.find((c) => c.symbol === "XOM")).toMatchObject({ verdict: "pass", confidence: 2 }); // still recorded and scored
    expect(at(3).picks.map((p) => p.symbol)).toEqual(["XOM"]);
  });

  it("keeps the hold between 1 and 5 days and prices the request", () => {
    expect(parseCall({ ...ok, picks: [{ ...ok.picks[0], hold_days: 30 }] }, ["XOM", "DAL"]).picks[0].holdDays).toBe(5);
    expect(costCents(4000, 600, 500, 2500)).toBe(3.5);
  });
});

describe("calendar", () => {
  it("keeps earnings for watched stocks only", async () => {
    const fake = (async () => new Response(JSON.stringify({ earningsCalendar: [{ date: "2026-12-03", symbol: "DAL", hour: "bmo" }, { date: "2026-12-03", symbol: "ZZZZ", hour: "amc" }] }))) as unknown as typeof fetch;
    expect(await fetchEarnings("k", "2026-12-01", "2026-12-10", fake)).toEqual([{ date: "2026-12-03", kind: "earnings", symbol: "DAL", label: "DAL earnings", detail: "before the open" }]);
  });

  it("keeps the economic releases that matter, and stores and reads them back", async () => {
    const fake = (async () => new Response(JSON.stringify({ release_dates: [{ release_name: "Consumer Price Index", date: "2026-12-10" }, { release_name: "H.8 Assets and Liabilities", date: "2026-12-04" }, { release_name: "Employment Situation", date: "2026-12-04" }, { release_name: "FOMC Press Release", date: "2026-12-02" }] }))) as unknown as typeof fetch;
    const rows = await fetchEconomic("k", "2026-12-01", "2026-12-10", fake);
    expect(rows.map((r) => r.label)).toEqual(["Inflation report (CPI)", "Jobs report"]);
    await saveCalendar(env.DB, [...rows, { date: "2026-12-03", kind: "earnings", symbol: "DAL", label: "DAL earnings", detail: "before the open" }]);
    await saveCalendar(env.DB, rows); // saving twice adds nothing
    expect(await calendarFor(env.DB, "DAL", "2026-12-01", "2026-12-08")).toEqual(["2026-12-03: DAL earnings (before the open)", "2026-12-04: Jobs report"]);
    expect(await calendarFor(env.DB, "XOM", "2026-12-01", "2026-12-08")).toEqual(["2026-12-04: Jobs report"]);
  });
});

describe("the daily call", () => {
  const said: { kind: string; text: string }[] = [];
  const placed: OrderRequest[] = [];
  let asked: Packet[][] = [];
  let backdrops: string[][] = [];

  function ctx(now: Date, over: Partial<CallCtx> & { answer?: (p: Packet[]) => unknown; fail?: boolean } = {}): Promise<CallCtx> {
    const history = bars("2026-11-30", [100, 105, 100, 100, 100, 100, 100, 105, 106, 107, 108, 109, 110, 110]);
    return getSettings(env.DB).then((settings) => ({
      db: env.DB, now, mode: "paper" as const, enabled: true, settings, bookEquityCents: 250_000, anthropicKey: "test-key",
      notify: async (kind: string, text: string) => void said.push({ kind, text }),
      broker: {
        clock: async () => ({ is_open: true, next_open: "", next_close: "" }),
        dailyBars: async (symbols: string[]) => Object.fromEntries(symbols.map((s) => [s, history])),
        latestPrices: async (symbols: string[]) =>
          Object.fromEntries(symbols.map((s) => [s, { price: s === "XOM" ? 115.5 : s === "DAL" ? 104.5 : 110.1, at: now.getTime(), prevClose: 110 }])),
        placeOrder: async (req: OrderRequest) => {
          placed.push(req);
          return { id: `o${placed.length}`, client_order_id: req.clientOrderId, status: "new", symbol: req.symbol, qty: String(req.qty), filled_qty: "0", filled_avg_price: null } as AlpacaOrder;
        },
        order: async () => ({}) as AlpacaOrder,
        orderByClientId: async () => null,
        cancelOrder: async () => {},
        news: async (symbols: string[]) => [{ id: 1, headline: `${symbols[0]} headline`, source: "s", url: "", symbols, created_at: "" }],
      },
      ask: async (_k: string, model: string, _d: string, packets: Packet[], maxPicks: number, backdrop: string[] = []): Promise<ClaudeResult> => {
        asked.push(packets);
        backdrops.push(backdrop);
        if (over.fail) throw new Error("Claude request failed with HTTP 529");
        const raw = over.answer ? over.answer(packets) : { market_read: "Energy leads.", candidates: packets.map((p) => ({ symbol: p.symbol, verdict: p.symbol === "XOM" ? "buy" : "pass", expected: p.symbol === "XOM" ? "up" : "down", confidence: 4, reason: "because" })), picks: [{ symbol: "XOM", hold_days: 2, thesis: "Cut is bigger than expected.", wrong_if: "Crude gives back the move." }] };
        return { call: parseCall(raw, packets.map((p) => p.symbol), maxPicks), model, inputTokens: 4000, outputTokens: 600 };
      },
      ...over,
    }));
  }
  const run = async (n: number, over: Parameters<typeof ctx>[1] = {}) => {
    for (let k = 0; k < n; k++) await runDailyCall(await ctx(min(k), over));
  };

  beforeEach(async () => {
    said.length = 0;
    placed.length = 0;
    asked = [];
    backdrops = [];
    await env.DB.batch([
      env.DB.prepare("DELETE FROM trades"), env.DB.prepare("DELETE FROM events"), env.DB.prepare("DELETE FROM headlines"),
      env.DB.prepare("DELETE FROM calls"), env.DB.prepare("DELETE FROM call_days"), env.DB.prepare("DELETE FROM calendar"),
      env.DB.prepare("DELETE FROM settings WHERE key IN ('call', 'graded', 'calendar_sources')"),
      env.DB.prepare("UPDATE settings SET value = 'false' WHERE key IN ('paused', 'kill_switch_tripped')"),
    ]);
  });

  it("adds a second news source, filings and the market backdrop, and survives a source failing", async () => {
    await env.DB.prepare("INSERT OR REPLACE INTO drivers (series, date, value) VALUES ('VIXCLS', '2026-11-30', 16.2)").run();
    const fetchFn = (async (url: string) => {
      if (url.includes("/company-news")) return new Response(JSON.stringify([{ headline: "A second source headline", datetime: 2 }, { headline: "XOM HEADLINE!", datetime: 1 }]));
      return new Response("{}", { status: 403 });
    }) as unknown as typeof fetch;
    await run(6, { finnhubKey: "fk", fetchFn });
    const xom = asked[0].find((p) => p.symbol === "XOM") as Packet;
    expect(xom.headlines).toEqual(["XOM headline", "A second source headline"]); // the repeat is dropped
    expect(xom.filings).toEqual(["SEC filings unknown: the lookup failed."]);
    expect(backdrops[0][0]).toBe("S&P 500 (SPY): +0.1% today");
    expect(backdrops[0].at(-1)).toBe("VIX (fear gauge): 16.2 at the close on 2026-11-30");
    await env.DB.prepare("DELETE FROM drivers").run();
  });

  it("picks the movers, builds context one a minute, asks once, records every view, and buys the pick", async () => {
    await run(6); // grade, pick, context x2, ask, then nothing
    expect(asked.length).toBe(1);
    expect(asked[0].map((p) => p.symbol).sort()).toEqual(["DAL", "XOM"]); // the only two moving 2% or more
    const xom = asked[0].find((p) => p.symbol === "XOM")!;
    expect(xom.why).toBe("+5.0% today");
    expect(xom.history.similarDays).toBe(2);
    expect(xom.headlines).toEqual(["XOM headline"]);
    expect(xom.calendar).toEqual(["Earnings dates unknown: do not assume none are near.", "Economic release dates unknown."]);

    const calls = (await env.DB.prepare("SELECT symbol, picked, expected, price_cents, hold_days FROM calls ORDER BY symbol").all()).results;
    expect(calls).toEqual([{ symbol: "DAL", picked: 0, expected: "down", price_cents: 10450, hold_days: null }, { symbol: "XOM", picked: 1, expected: "up", price_cents: 11550, hold_days: 2 }]);
    const day = await env.DB.prepare("SELECT picks, bought, cost_cents FROM call_days").first<any>();
    expect(day).toEqual({ picks: "XOM", bought: "XOM", cost_cents: 3.5 });

    expect(placed).toEqual([expect.objectContaining({ symbol: "XOM", side: "buy", qty: 0.865 })]);
    const t = await env.DB.prepare("SELECT sleeve, stop_pct, max_hold_days, label FROM trades").first<any>();
    expect(t).toMatchObject({ sleeve: "news_bet", stop_pct: 0.05, max_hold_days: 2 });
    expect(t.label).toContain("Cut is bigger than expected.");
    expect(said.at(-1)!.text).toContain("BUY XOM, target +4.0%, stop -5.0%, 2 days at most. Cut is bigger than expected.");
    expect(said.at(-1)!.text).toContain("Buy order sent (paper).");
  });

  it("puts a stock with a watchlist headline on the list even when it is not moving", async () => {
    await env.DB.prepare("INSERT INTO headlines (dedupe_key, source, headline, group_id, phrase, tier, symbols, published_at) VALUES ('k1', 's', 'h', 'airlines', 'pilot strike', 'alert', '[\"UAL\"]', ?)").bind(new Date(T0 - 3_600_000).toISOString()).run();
    await run(6);
    const ual = asked[0].find((p) => p.symbol === "UAL")!;
    expect(ual.why).toBe('watchlist headline (airlines: "pilot strike"); +0.1% today');
  });

  it("makes no bet when Claude passes, and still records the views", async () => {
    await run(6, { answer: (p) => ({ market_read: "Nothing clear.", candidates: p.map((x) => ({ symbol: x.symbol, verdict: "pass", expected: "unclear", confidence: 2, reason: "priced in" })), picks: [] }) });
    expect(placed).toEqual([]);
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM calls").first<{ n: number }>())!.n).toBe(2);
    expect(said.at(-1)!.text).toContain("CLAUDE'S MORNING CALL\nNo news bet from Claude.");
    // The rules trade without Claude, and the message says so.
    expect(said.at(-1)!.text).toContain("the price rules trade on their own. Nothing from them so far today.");
  });

  it("does not buy while paused, and says why", async () => {
    await env.DB.prepare("UPDATE settings SET value = 'true' WHERE key = 'paused'").run();
    await run(6);
    expect(placed).toEqual([]);
    expect(said.at(-1)!.text).toContain("Not bought: bot is paused.");
  });

  it("does nothing without a Claude key, once", async () => {
    await run(4, { anthropicKey: undefined });
    expect(asked).toEqual([]);
    expect((await env.DB.prepare("SELECT note FROM call_days").first<{ note: string }>())!.note).toContain("No Claude API key");
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM events WHERE kind = 'call_skipped'").first<{ n: number }>())!.n).toBe(1);
  });

  it("stops when the month's Claude budget is used up", async () => {
    await env.DB.prepare("INSERT INTO call_days (for_date, cost_cents, created_at) VALUES ('2026-12-01x', 2100, 'x')").run();
    await run(4);
    expect(asked).toEqual([]);
  });

  it("gives up after three failed requests and tells the human", async () => {
    await run(9, { fail: true });
    expect(asked.length).toBe(3);
    expect(placed).toEqual([]);
    expect(said.map((s) => s.kind)).toEqual(["call_failed"]);
  });

  it("buys up to three picks when Claude likes more than one", async () => {
    await run(6, { answer: (p) => ({ market_read: "Two setups.", candidates: p.map((x) => ({ symbol: x.symbol, verdict: "buy", expected: "up", confidence: 4, reason: "r" })), picks: p.map((x) => ({ symbol: x.symbol, hold_days: 1, thesis: "t", wrong_if: "w" })) }) });
    expect(placed.map((o) => o.symbol).sort()).toEqual(["DAL", "XOM"]);
    expect((await env.DB.prepare("SELECT bought FROM call_days").first<{ bought: string }>())!.bought.split(",").sort()).toEqual(["DAL", "XOM"]);
  });

  it("asks only once a day", async () => {
    await run(12);
    expect(asked.length).toBe(1);
    expect(placed.length).toBe(1);
  });

  it("grades earlier calls against what the price did", async () => {
    await env.DB.prepare("INSERT INTO calls (for_date, symbol, picked, verdict, expected, price_cents, created_at) VALUES ('2026-11-20', 'XOM', 1, 'buy', 'up', 10000, 'x')").run();
    await run(1);
    const g = await env.DB.prepare("SELECT ret_0d, ret_1d, ret_5d, graded_at FROM calls").first<any>();
    // The test history closes at 105 on Nov 20, then 106, and 110 five trading days later.
    expect(g.ret_0d).toBe(0.05);
    expect(g.ret_1d).toBe(0.06);
    expect(g.ret_5d).toBe(0.1);
    expect(g.graded_at).not.toBeNull();
  });
});

describe("the request to Claude", () => {
  const packet = { symbol: "XOM", price: 100, why: "w", headlines: [], filings: [], technicals: [], history: buildHistory(bars("2026-11-30", [100, 105]), 100)!, calendar: [] };
  const reply = (content: unknown[], status = 200, body?: unknown) => (async (_u: string, init: RequestInit) => {
    sent.push(JSON.parse(String(init.body)));
    return new Response(JSON.stringify(body ?? { model: "m", content, usage: { input_tokens: 10, output_tokens: 5 } }), { status });
  }) as unknown as typeof fetch;
  const sent: any[] = [];

  it("offers the form without forcing it, and reads the form out from among thinking blocks", async () => {
    const { askClaude } = await import("../src/lib/claude");
    const input = { market_read: "m", candidates: [{ symbol: "XOM", verdict: "buy", expected: "up", confidence: 3, reason: "r" }], picks: [{ symbol: "XOM", hold_days: 2, thesis: "t", wrong_if: "w" }] };
    const r = await askClaude("k", "claude-opus-5-5", "2026-12-01", [packet], 3, [], false, reply([{ type: "thinking" }, { type: "tool_use", input }]));
    expect(sent.at(-1).tool_choice).toEqual({ type: "auto" });
    expect(r.call.picks.map((p) => p.symbol)).toEqual(["XOM"]);
  });

  it("treats a plain-text answer as a failed try, and reports Anthropic's reason on an error", async () => {
    const { askClaude } = await import("../src/lib/claude");
    await expect(askClaude("k", "m", "d", [packet], 3, [], false, reply([{ type: "text", text: "I think..." }]))).rejects.toThrow("without using the call form");
    await expect(askClaude("k", "m", "d", [packet], 3, [], false, reply([], 400, { error: { message: "tool_choice: not supported" } }))).rejects.toThrow("HTTP 400: tool_choice: not supported");
  });
});
