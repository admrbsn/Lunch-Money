import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import type { AlpacaOrder } from "../src/lib/alpaca";
import { getSettings } from "../src/lib/db";
import { enter, type Broker, type EngineCtx } from "../src/lib/engine";
import { fetchShortInterest } from "../src/lib/finra";
import { fetchInsiderLine } from "../src/lib/finnhub";
import { CANDLE_RULES } from "../src/lib/rules";
import { groupOf } from "../src/lib/sectors";
import { buzzLine, crowdRisk, fetchBuzz, type SocialSnapshot } from "../src/lib/social";

const T0 = Date.UTC(2026, 11, 1, 14, 50); // Tue Dec 1, 2026, 9:50 AM Eastern
const json = (body: unknown, status = 200) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
const set = (key: string, value: unknown) => env.DB.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)").bind(key, JSON.stringify(value)).run();

const broker: Broker = {
  clock: async () => ({ is_open: true, next_open: "", next_close: "" }),
  dailyBars: async () => ({}),
  latestPrices: async () => ({}),
  placeOrder: async (req) => ({ id: "o1", client_order_id: req.clientOrderId, status: "new", symbol: req.symbol, qty: String(req.qty), filled_qty: "0", filled_avg_price: null }) as AlpacaOrder,
  order: async () => ({}) as AlpacaOrder,
  orderByClientId: async () => null,
  cancelOrder: async () => {},
  account: async () => ({ equity: "100000", shorting_enabled: true }),
  asset: async () => ({ tradable: true, shortable: true, easy_to_borrow: true }),
};
const ctx = async (mode: "paper" | "live"): Promise<EngineCtx> => ({ db: env.DB, broker, now: new Date(T0), mode, enabled: true, settings: await getSettings(env.DB), bookEquityCents: 250_000, notify: async () => {} });
const plan = (symbol: string, sleeve: string, side: "long" | "short" = "long") => ({ symbol, sleeve, side, dataAgeDays: 0, stopPct: 0.08, maxHoldDays: 10, label: "test", signal: {} });
const hold = (symbol: string) => env.DB.prepare("INSERT INTO trades (mode, shadow, sleeve, symbol, side, qty, status, created_at, notional_cents) VALUES ('paper', 0, 'rule_c_stocks', ?, 'long', 1, 'open', '2026-11-30', 10000)").bind(symbol).run();

beforeEach(async () => {
  await env.DB.batch([env.DB.prepare("DELETE FROM trades"), env.DB.prepare("DELETE FROM events"), env.DB.prepare("DELETE FROM short_interest"), env.DB.prepare("DELETE FROM settings WHERE key = 'social'"), env.DB.prepare("UPDATE settings SET value = 'false' WHERE key IN ('paused', 'kill_switch_tripped')")]);
  await set("sleeves", { rule_c: true, news_bet: true, rule_c_stocks: true, rule_c_short: true, candles: true });
  await set("shorts_on", true);
  await set("max_per_sector", 3);
});

describe("sector groups", () => {
  it("puts every symbol the scan reads into a named group", () => {
    const missing = CANDLE_RULES.symbols.filter((s) => groupOf(s) === s);
    expect(missing).toEqual([]);
    expect(groupOf("DHI")).toBe("Housing");
    expect(groupOf("ITB")).toBe("Housing");
    expect(groupOf("ZZZZ")).toBe("ZZZZ");
  });

  it("refuses a fourth open bet in the same group", async () => {
    for (const s of ["DHI", "LEN", "PHM"]) await hold(s);
    const res = await enter(await ctx("paper"), plan("TOL", "rule_c_stocks"), 100);
    expect(res.placed).toBe(false);
    expect(res.reasons).toContain("already 3 open in Housing (the cap is 3)");
    const other = await enter(await ctx("paper"), plan("XOM", "rule_c_stocks"), 100);
    expect(other.placed).toBe(true);
  });
});

describe("crowded shorts", () => {
  it("refuses to short a stock with 5+ days to cover", async () => {
    await env.DB.prepare("INSERT INTO short_interest VALUES ('F', '2026-11-14', 300000000, 48000000, 6.25, '2026-11-20')").run();
    const res = await enter(await ctx("live"), plan("F", "rule_c_short", "short"), 12); // live: an untested rule's shadow bet, same checks
    expect(res.reasons).toContain("F is a crowded short: 6.3 days to cover (FINRA, 2026-11-14)");
  });

  it("refuses to short what Reddit is piling into, and leaves longs alone", async () => {
    await set("social", { at: "", items: [{ ticker: "F", rank: 9, mentions: 400, mentions24hAgo: 350, rank24hAgo: 11, upvotes: 0 }] });
    const res = await enter(await ctx("live"), plan("F", "rule_c_short", "short"), 12);
    expect(res.reasons).toContain("F is #9 on Reddit's most-mentioned list: too hot to short");
    const long = await enter(await ctx("live"), plan("F", "rule_c_stocks"), 12);
    expect(long.placed).toBe(true);
  });

  it("spots a sudden surge in mentions further down the list", () => {
    const snap: SocialSnapshot = { at: "", items: [{ ticker: "KSS", rank: 60, mentions: 90, mentions24hAgo: 20, rank24hAgo: 140, upvotes: 0 }] };
    expect(crowdRisk(snap, "KSS")).toBe("Reddit mentions of KSS jumped from 20 to 90 in a day");
    expect(crowdRisk(snap, "WMT")).toBeNull();
    expect(buzzLine(snap, "KSS")).toBe("Reddit: #60 most mentioned stock across the stock subreddits, 90 mentions in 24 hours (20 a day earlier).");
  });
});

describe("data sources", () => {
  it("reads ApeWisdom, whose numbers come as strings", async () => {
    const items = await fetchBuzz(json({ count: 2, results: [{ rank: "1", ticker: "nvda", name: "NVIDIA", mentions: "512", upvotes: "3000", rank_24h_ago: "2", mentions_24h_ago: "400" }] }));
    expect(items).toEqual([{ ticker: "NVDA", rank: 1, mentions: 512, mentions24hAgo: 400, rank24hAgo: 2, upvotes: 3000 }]);
  });

  it("keeps each symbol's newest short interest report, working out days to cover if missing", async () => {
    const rows = [
      { symbolCode: "F", settlementDate: "2026-11-14", currentShortPositionQuantity: 300, averageDailyVolumeQuantity: 100, daysToCoverQuantity: 3 },
      { symbolCode: "F", settlementDate: "2026-11-28", currentShortPositionQuantity: 500, averageDailyVolumeQuantity: 100 },
    ];
    expect(await fetchShortInterest(["F"], "2026-12-01", json(rows))).toEqual([{ symbol: "F", settlementDate: "2026-11-28", sharesShort: 500, avgDailyVolume: 100, daysToCover: 5 }]);
    await expect(fetchShortInterest(["F"], "2026-12-01", json({}, 401))).rejects.toThrow("it wants a free API credential");
  });

  it("sums up insider buying, which matters, apart from selling, which mostly doesn't", async () => {
    const data = [
      { name: "A", change: 10000, transactionCode: "P", transactionPrice: 50 },
      { name: "B", change: 4000, transactionCode: "P", transactionPrice: 50 },
      { name: "C", change: -200000, transactionCode: "S", transactionPrice: 50 },
      { name: "D", change: 5000, transactionCode: "M", transactionPrice: 0 },
    ];
    expect(await fetchInsiderLine("k", "X", "2026-09-01", json({ data }))).toBe("Insiders, last 90 days: 2 open-market buys by 2 insiders ($700K); 1 sale ($10.0M).");
  });
});
