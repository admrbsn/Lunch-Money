import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import type { AlpacaOrder, OrderRequest } from "../src/lib/alpaca";
import type { CallCtx } from "../src/lib/call";
import { parseCall, type ClaudeResult, type Packet } from "../src/lib/claude";
import { getSettings, setStatus } from "../src/lib/db";
import { MIDDAY, runMidday, type MiddayState } from "../src/lib/midday";

// Tuesday Dec 1, 2026. 16:00 UTC is 11:00 AM Eastern.
const at = (minute: number) => new Date(Date.UTC(2026, 11, 1, 16, minute));
const TODAY = "2026-12-01";

function bars(): { t: string; o: number; h: number; l: number; c: number }[] {
  const out = [];
  const d = new Date(Date.UTC(2026, 10, 30));
  while (out.length < 300) {
    if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) out.unshift({ t: d.toISOString().slice(0, 10), o: 100, h: 100, l: 100, c: 100 });
    d.setUTCDate(d.getUTCDate() - 1);
  }
  return out;
}

describe("midday looks", () => {
  const said: { kind: string; text: string }[] = [];
  const placed: OrderRequest[] = [];
  let asked: { packets: Packet[]; maxPicks: number; backdrop: string[] }[] = [];
  let px: Record<string, number> = {};

  async function ctx(now: Date, answer?: (p: Packet[]) => unknown): Promise<CallCtx> {
    const settings = await getSettings(env.DB);
    return {
      db: env.DB, now, mode: "paper", enabled: true, settings, bookEquityCents: 250_000, anthropicKey: "k",
      notify: async (kind: string, text: string) => void said.push({ kind, text }),
      broker: {
        clock: async () => ({ is_open: true, next_open: "", next_close: "" }),
        dailyBars: async (symbols: string[]) => Object.fromEntries(symbols.map((s) => [s, bars()])),
        latestPrices: async (symbols: string[]) => Object.fromEntries(symbols.map((s) => [s, { price: px[s] ?? 100, at: now.getTime(), prevClose: 100 }])),
        placeOrder: async (req: OrderRequest) => {
          placed.push(req);
          return { id: `o${placed.length}`, client_order_id: req.clientOrderId, status: "new", symbol: req.symbol, qty: String(req.qty), filled_qty: "0", filled_avg_price: null } as AlpacaOrder;
        },
        order: async () => ({}) as AlpacaOrder,
        orderByClientId: async () => null,
        cancelOrder: async () => {},
        news: async () => [],
      },
      ask: async (_k: string, model: string, _d: string, packets: Packet[], maxPicks: number, backdrop: string[] = []): Promise<ClaudeResult> => {
        asked.push({ packets, maxPicks, backdrop });
        const raw = answer ? answer(packets) : { market_read: "Quiet.", candidates: packets.map((p) => ({ symbol: p.symbol, verdict: "pass", expected: "unclear", confidence: 2, reason: "unexplained" })), picks: [] };
        return { call: parseCall(raw, packets.map((p) => p.symbol), maxPicks), model, inputTokens: 3000, outputTokens: 400 };
      },
    } as unknown as CallCtx;
  }
  const tick = async (minute: number, answer?: (p: Packet[]) => unknown) => runMidday(await ctx(at(minute), answer));
  const state = async () => (await getSettings(env.DB)).midday as MiddayState;
  const events = async (kind: string) => (await env.DB.prepare("SELECT detail FROM events WHERE kind = ?").bind(kind).all<{ detail: string }>()).results.map((r) => r.detail);

  beforeEach(async () => {
    said.length = 0;
    placed.length = 0;
    asked = [];
    px = {};
    await env.DB.batch([
      env.DB.prepare("DELETE FROM trades"), env.DB.prepare("DELETE FROM events"), env.DB.prepare("DELETE FROM headlines"),
      env.DB.prepare("DELETE FROM calls"), env.DB.prepare("DELETE FROM looks"), env.DB.prepare("DELETE FROM call_days"),
      env.DB.prepare("DELETE FROM settings WHERE key IN ('midday', 'pending_bets')"),
      env.DB.prepare("UPDATE settings SET value = 'false' WHERE key IN ('paused', 'kill_switch_tripped', 'approve_news_bets')"),
      env.DB.prepare("UPDATE settings SET value = '3' WHERE key = 'news_bets_per_day'"),
      env.DB.prepare("UPDATE settings SET value = '5' WHERE key = 'midday_looks_per_day'"),
    ]);
    await setStatus(env.DB, "call", { date: TODAY, step: "done", candidates: [], packets: [], next: 0, attempts: 0 });
  });

  it("waits for the morning call, and does nothing on a quiet day", async () => {
    await setStatus(env.DB, "call", { date: TODAY, step: "ask", candidates: [], packets: [], next: 0, attempts: 0 });
    px = { AMD: 110 };
    await tick(0);
    expect(await state()).toBeUndefined();

    await setStatus(env.DB, "call", { date: TODAY, step: "done", candidates: [], packets: [], next: 0, attempts: 0 });
    px = {};
    await tick(0);
    await tick(5);
    expect((await state()).used).toBe(0);
    expect(asked.length).toBe(0);
  });

  it("only checks every five minutes", async () => {
    px = { AMD: 110 };
    await tick(3);
    expect(await state()).toBeUndefined();
  });

  it("looks at a sudden move: context a stock a minute, one request, views recorded as look 1", async () => {
    await tick(0); // sets the anchor at 100
    px = { AMD: 103 };
    await tick(5); // AMD +3% in 5 minutes: starts look 1
    expect((await state()).look?.candidates.map((x) => x.symbol)).toEqual(["AMD"]);
    await tick(6); // context
    await tick(7); // ask
    expect(asked.length).toBe(1);
    expect(asked[0].backdrop[0]).toContain("This is midday look 1 at 11:07 AM Eastern, not the morning call. It was triggered by: AMD (+3.0% in the last 5 minutes; +3.0% today).");
    const rows = (await env.DB.prepare("SELECT symbol, look, picked FROM calls").all()).results;
    expect(rows).toEqual([{ symbol: "AMD", look: 1, picked: 0 }]);
    const look = await env.DB.prepare("SELECT look, reason, picks, cost_cents FROM looks").first<{ look: number; reason: string; picks: string | null; cost_cents: number }>();
    expect(look?.look).toBe(1);
    expect(look?.picks).toBeNull();
    expect(look?.cost_cents).toBeGreaterThan(0);
    expect(said.at(-1)!.text).toContain("MIDDAY LOOK 1 OF 5");
    expect(said.at(-1)!.text).toContain("No news bet from Claude.");
    expect((await state()).look).toBeUndefined();

    // The same stock does not set off a second look today.
    px = { AMD: 107 };
    await tick(10);
    await tick(15);
    expect((await state()).used).toBe(1);
  });

  it("buys a midday pick through the guardrails, and a stock seen in the morning can be seen again", async () => {
    await env.DB.prepare("INSERT INTO calls (for_date, symbol, look, verdict, expected, price_cents, created_at) VALUES (?, 'AMD', 0, 'pass', 'unclear', 10000, ?)").bind(TODAY, at(0).toISOString()).run();
    await tick(0);
    px = { AMD: 97 };
    const buy = (p: Packet[]) => ({ market_read: "AMD dip.", candidates: p.map((x) => ({ symbol: x.symbol, verdict: "buy", expected: "up", confidence: 4, reason: "overdone" })), picks: [{ symbol: "AMD", hold_days: 2, thesis: "Dip on no news.", wrong_if: "It keeps falling." }] });
    await tick(5, buy);
    await tick(6, buy);
    await tick(7, buy);
    expect(placed.map((o) => o.symbol)).toEqual(["AMD"]);
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM calls WHERE symbol = 'AMD'").first<{ n: number }>())?.n).toBe(2);
    expect((await env.DB.prepare("SELECT bought FROM looks").first<{ bought: string }>())?.bought).toBe("AMD");
  });

  it("looks at a new alert headline, and at a big move in a stock not yet looked at", async () => {
    await tick(0);
    await env.DB.prepare("INSERT INTO headlines (dedupe_key, source, headline, group_id, phrase, tier, symbols, published_at) VALUES ('t:1', 's', 'DAL cuts its outlook', 'airlines', 'cuts outlook', 'alert', '[\"DAL\"]', ?)").bind(at(2).toISOString()).run();
    await tick(5);
    expect((await state()).look?.reason).toContain('DAL (new headline: "DAL cuts its outlook"');

    await env.DB.prepare("DELETE FROM settings WHERE key = 'midday'").run();
    px = { XOM: 105 }; // already up 5% at the first check: no anchor yet, so it is a big move, not a sudden one
    await tick(10);
    expect((await state()).look?.reason).toBe("XOM (a big move not looked at yet today, +5.0% against the S&P 500; +5.0% today)");
  });

  it("measures a big move against the market, so a stock rising with everything else does not count", async () => {
    px = { SPY: 102, XOM: 105 }; // up 5%, but only 3% more than the market
    await tick(0);
    expect((await state()).look).toBeUndefined();

    await env.DB.prepare("DELETE FROM settings WHERE key = 'midday'").run();
    px = { SPY: 102, XOM: 106.5 };
    await tick(5);
    expect((await state()).look?.reason).toBe("XOM (a big move not looked at yet today, +4.5% against the S&P 500; +6.5% today)");
  });

  it("holds a big move until 45 minutes after the last look, then takes everything that crossed in one look", async () => {
    await setStatus(env.DB, "midday", { date: TODAY, used: 1, missed: 0, seenHeadline: 0, flagged: [], lastLookAt: at(0).getTime() });
    px = { XOM: 105, DAL: 95 };
    await tick(5);
    let st = await state();
    expect(st.look).toBeUndefined();
    expect(st.used).toBe(1);
    expect(st.missed).toBe(0);
    expect(st.flagged).toEqual([]); // held, not used up

    await tick(40);
    expect((await state()).look).toBeUndefined();
    await tick(45);
    st = await state();
    expect(st.look?.candidates.map((x) => x.symbol).sort()).toEqual(["DAL", "XOM"]);
    expect(st.used).toBe(2);
  });

  it("keeps the last two looks for headlines and sudden moves", async () => {
    await env.DB.prepare("UPDATE settings SET value = '5' WHERE key = 'midday_looks_per_day'").run();
    // Three looks used, long enough ago that the gap has passed.
    await setStatus(env.DB, "midday", { date: TODAY, used: 3, missed: 0, seenHeadline: 0, flagged: [], lastLookAt: at(0).getTime() - 3_600_000 });
    px = { XOM: 105 };
    await tick(0); // a big move on its own: not allowed to use look 4
    let st = await state();
    expect(st.look).toBeUndefined();
    expect(st.used).toBe(3);
    expect((await events("look_skipped"))[0]).toContain("the last 2 of today's 5 looks are kept for headlines and sudden moves");

    px = { XOM: 105, AMD: 103 };
    await tick(5); // AMD moved 3% in five minutes: that is what the kept looks are for
    st = await state();
    expect(st.look?.candidates.map((x) => x.symbol)).toEqual(["AMD"]);
    expect(st.used).toBe(4);
  });

  it("does not make a headline or a sudden move wait", async () => {
    await setStatus(env.DB, "midday", { date: TODAY, used: 1, missed: 0, seenHeadline: 0, flagged: [], lastLookAt: at(0).getTime(), anchor: { at: at(0).getTime(), prices: { AMD: 100 } } });
    px = { AMD: 103, XOM: 105 };
    await tick(5);
    // AMD moved suddenly, so the look starts now, and the waiting big move rides along.
    expect((await state()).look?.candidates.map((x) => x.symbol)).toEqual(["AMD", "XOM"]);
  });

  it("takes at most three stocks a look, the strongest first", async () => {
    await tick(0);
    px = { AMD: 102.1, NVDA: 106, INTC: 97, MU: 103 };
    await tick(5);
    expect((await state()).look?.candidates.map((x) => x.symbol)).toEqual(["NVDA", "INTC", "MU"]);
  });

  it("stops at the cap and logs what it did not look at", async () => {
    await env.DB.prepare("UPDATE settings SET value = '1' WHERE key = 'midday_looks_per_day'").run();
    await tick(0);
    px = { AMD: 103 };
    await tick(5);
    await tick(6);
    await tick(7);
    px = { AMD: 103, NVDA: 104 };
    await tick(10);
    const st = await state();
    expect(st.used).toBe(1);
    expect(st.missed).toBe(1);
    expect(st.look).toBeUndefined();
    expect((await events("look_skipped"))[0]).toContain("today's 1 midday looks are used up");
    expect((await events("look_skipped"))[0]).toContain("NVDA");
    expect(asked.length).toBe(1);
  });

  it("does not look when it is switched off, or after 3:30 PM Eastern", async () => {
    await env.DB.prepare("UPDATE settings SET value = '0' WHERE key = 'midday_looks_per_day'").run();
    px = { AMD: 110 };
    await tick(0);
    expect(await state()).toBeUndefined();

    await env.DB.prepare("UPDATE settings SET value = '5' WHERE key = 'midday_looks_per_day'").run();
    await runMidday(await ctx(new Date(Date.UTC(2026, 11, 1, 20, 35)))); // 3:35 PM Eastern
    expect(await state()).toBeUndefined();
    expect(MIDDAY.lastMinute).toBe(930);
  });
});
