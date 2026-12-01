import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import type { AlpacaOrder, Bar, OrderRequest } from "../src/lib/alpaca";
import { getSettings, setStatus } from "../src/lib/db";
import { runTrading, scanList, type Broker } from "../src/lib/engine";
import { RULE_C_LIVE, WATCHED } from "../src/lib/rules";

// Tuesday Dec 1, 2026, 9:50 AM Eastern: 20 minutes after the open.
const T0 = Date.UTC(2026, 11, 1, 14, 50);
const TODAY = "2026-12-01";
const at = (n: number) => new Date(T0 + n * 60_000);

/** Weekday bars ending Nov 30: a steady slope, then `tail` as the last closes. */
function series(start: number, step: number, tail: number[] = [], n = 260): Bar[] {
  const out: Bar[] = [];
  const d = new Date("2026-11-30T00:00:00Z");
  while (out.length < n) {
    if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) out.unshift({ t: d.toISOString().slice(0, 10), o: 0, h: 0, l: 0, c: 0 });
    d.setUTCDate(d.getUTCDate() - 1);
  }
  out.forEach((b, k) => { const c = start + k * step; Object.assign(b, { o: c, h: c + 0.1, l: c - 0.1, c }); });
  tail.forEach((c, k) => Object.assign(out[n - tail.length + k], { o: c, h: c + 0.1, l: c - 0.1, c }));
  return out;
}
const UP_DIP = series(10, 0.02, [15.0, 14.9, 14.8]); // uptrend, three down closes
const DOWN_RALLY = series(20, -0.02, [14.5, 14.6, 14.7, 14.8]); // downtrend, three up closes

function fake(bars: Record<string, Bar[]>, prices: Record<string, number>) {
  const orders = new Map<string, AlpacaOrder>();
  const placed: OrderRequest[] = [];
  const state = { now: at(0), prices: { ...prices } };
  const broker: Broker = {
    clock: async () => ({ is_open: true, next_open: "", next_close: new Date(Date.UTC(2026, 11, 1, 21, 0)).toISOString() }),
    dailyBars: async (symbols) => Object.fromEntries(symbols.map((s) => [s, bars[s] ?? []])),
    latestPrices: async (symbols) => Object.fromEntries(symbols.filter((s) => state.prices[s]).map((s) => [s, { price: state.prices[s], at: state.now.getTime() }])),
    placeOrder: async (req) => {
      placed.push(req);
      const order = { id: `o${placed.length}`, client_order_id: req.clientOrderId, status: "new", symbol: req.symbol, qty: String(req.qty), filled_qty: "0", filled_avg_price: null } as AlpacaOrder;
      orders.set(order.id, order);
      return order;
    },
    order: async (id) => orders.get(id)!,
    orderByClientId: async () => null,
    cancelOrder: async () => {},
    account: async () => ({ equity: "100000", shorting_enabled: true }),
    asset: async () => ({ tradable: true, shortable: true, easy_to_borrow: true }),
  };
  const fill = (id: string, price: number) => Object.assign(orders.get(id)!, { status: "filled", filled_qty: orders.get(id)!.qty, filled_avg_price: String(price) });
  return { broker, placed, fill, state };
}

async function tick(f: ReturnType<typeof fake>, now: Date) {
  f.state.now = now;
  await runTrading({ db: env.DB, broker: f.broker, now, mode: "paper", enabled: true, settings: await getSettings(env.DB), bookEquityCents: 250_000, notify: async () => {} });
}
/** Points today's scan at the batch that holds `symbol`. */
const scanAt = (symbol: string, market: "up" | "down") =>
  setStatus(env.DB, "scan", { date: TODAY, next: Math.floor(scanList(TODAY).indexOf(symbol) / RULE_C_LIVE.batch) * RULE_C_LIVE.batch, marketUp: market === "up", marketDown: market === "down" });
const trades = async () => (await env.DB.prepare("SELECT * FROM trades ORDER BY id").all<any>()).results;
const set = (key: string, value: unknown) => env.DB.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)").bind(key, JSON.stringify(value)).run();
const events = async (kind: string) => (await env.DB.prepare("SELECT detail FROM events WHERE kind = ?").bind(kind).all()).results;

describe("rule C on individual stocks", () => {
  beforeEach(async () => {
    await env.DB.batch([env.DB.prepare("DELETE FROM trades"), env.DB.prepare("DELETE FROM events"), env.DB.prepare("UPDATE settings SET value = 'false' WHERE key IN ('paused', 'kill_switch_tripped')")]);
    await set("sleeves", { rule_c: true, news_bet: true, rule_c_stocks: true, rule_c_short: true });
    await set("shorts_on", true);
  });

  it("scans the ETFs first, then all 151 stocks, starting at a different stock each day", () => {
    const today = scanList(TODAY);
    expect(today.length).toBe(RULE_C_LIVE.symbols.length + WATCHED.length);
    expect(today.slice(0, RULE_C_LIVE.symbols.length)).toEqual([...RULE_C_LIVE.symbols]);
    expect(new Set(today).size).toBe(today.length);
    expect(scanList("2026-12-02")[RULE_C_LIVE.symbols.length]).not.toBe(today[RULE_C_LIVE.symbols.length]);
  });

  it("buys a stock dip under its own sleeve, with rule C's stop", async () => {
    const f = fake({ F: UP_DIP }, { F: 14.8 });
    await scanAt("F", "up");
    await tick(f, at(1));
    expect(f.placed[0]).toMatchObject({ symbol: "F", side: "buy" });
    const [t] = await trades();
    expect(t).toMatchObject({ symbol: "F", sleeve: "rule_c_stocks", side: "long", stop_pct: 0.08, max_hold_days: 10 });
  });

  it("shorts a rally in a falling stock when the market is falling too", async () => {
    const f = fake({ F: DOWN_RALLY }, { F: 14.8 });
    await scanAt("F", "down");
    await tick(f, at(1));
    expect(f.placed[0]).toMatchObject({ symbol: "F", side: "sell", qty: 7 }); // whole shares: $100 / $14.80
    const [t] = await trades();
    expect(t).toMatchObject({ symbol: "F", sleeve: "rule_c_short", side: "short" });
    expect(t.stop_cents).toBe(Math.round(1480 * 1.08));
  });

  it("does not short when the market is up, or only unknown", async () => {
    const f = fake({ F: DOWN_RALLY }, { F: 14.8 });
    await scanAt("F", "up");
    await tick(f, at(1));
    await setStatus(env.DB, "scan", { date: TODAY, next: Math.floor(scanList(TODAY).indexOf("F") / 5) * 5, marketUp: false });
    await tick(f, at(2));
    expect(f.placed).toEqual([]);
  });

  it("stays quiet when the Shorting switch is off, and when a share costs too much", async () => {
    await set("shorts_on", false);
    const f = fake({ F: DOWN_RALLY }, { F: 14.8 });
    await scanAt("F", "down");
    await tick(f, at(1));
    expect(f.placed).toEqual([]);

    await set("shorts_on", true);
    const pricey = fake({ F: DOWN_RALLY.map((b) => ({ ...b, o: b.o * 20, h: b.h * 20, l: b.l * 20, c: b.c * 20 })) }, { F: 296 });
    await scanAt("F", "down");
    await tick(pricey, at(2));
    expect(pricey.placed).toEqual([]);
    expect(await events("entry_refused")).toEqual([]); // passed over, not logged as a refusal each time
  });

  it("each rule has its own switch", async () => {
    await set("sleeves", { rule_c: true, news_bet: true, rule_c_stocks: false, rule_c_short: false });
    const f = fake({ F: UP_DIP }, { F: 14.8 });
    await scanAt("F", "up");
    await tick(f, at(1));
    const g = fake({ F: DOWN_RALLY }, { F: 14.8 });
    await scanAt("F", "down");
    await tick(g, at(2));
    expect([...f.placed, ...g.placed]).toEqual([]);
  });

  it("covers a short once the close is back under its 5-day average, and leaves a news bet in the same stock alone", async () => {
    const f = fake({ F: DOWN_RALLY }, { F: 14.8 });
    await scanAt("F", "down");
    await tick(f, at(1));
    f.fill("o1", 14.8);
    await tick(f, at(2));
    expect((await trades())[0].status).toBe("open");
    // Backdate the entry so yesterday's bar counts, then give it a close under the 5-day average.
    await env.DB.prepare("UPDATE trades SET opened_at = '2026-11-27T15:00:00Z'").run();
    const under = fake({ F: series(20, -0.02, [14.6, 14.7, 14.0]) }, { F: 14.0 });
    Object.assign(under, { fill: under.fill });
    await scanAt("F", "down");
    await tick(under, at(3));
    expect(under.placed[0]).toMatchObject({ symbol: "F", side: "buy" });
    expect((await trades())[0].exit_reason).toBe("bounce");

    // The same bars with a news bet held: the mechanical exit does not touch it.
    await env.DB.prepare("DELETE FROM trades").run();
    await env.DB.prepare("INSERT INTO trades (mode, shadow, sleeve, symbol, side, qty, entry_cents, stop_cents, status, opened_at, created_at, notional_cents) VALUES ('paper', 0, 'news_bet', 'F', 'short', 7, 1480, 1554, 'open', '2026-11-27T15:00:00Z', '2026-11-27T15:00:00Z', 10360)").run();
    const news = fake({ F: series(20, -0.02, [14.6, 14.7, 14.0]) }, { F: 14.0 });
    await scanAt("F", "down");
    await tick(news, at(4));
    expect(news.placed).toEqual([]);
  });
});
