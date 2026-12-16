import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import type { AlpacaOrder, OrderRequest, StopOrderRequest } from "../src/lib/alpaca";
import { getSettings } from "../src/lib/db";
import { enter, runTrading, sizeLimits, type Broker, type EngineCtx } from "../src/lib/engine";

// Tuesday Dec 1, 2026, 9:50 AM Eastern: 20 minutes after the open.
const T0 = Date.UTC(2026, 11, 1, 14, 50);
const TODAY = "2026-12-01";
const at = (n: number) => new Date(T0 + n * 60_000);

function fake(prices: Record<string, number>) {
  const orders = new Map<string, AlpacaOrder>();
  const placed: OrderRequest[] = [];
  const stops: StopOrderRequest[] = [];
  const cancelled: string[] = [];
  const state = { now: at(0), prices: { ...prices } };
  const add = (o: Partial<AlpacaOrder> & { id: string }) => { const order = { status: "new", filled_qty: "0", filled_avg_price: null, client_order_id: "", symbol: "", qty: "0", ...o } as AlpacaOrder; orders.set(order.id, order); return order; };
  const broker: Broker = {
    clock: async () => ({ is_open: true, next_open: "", next_close: new Date(Date.UTC(2026, 11, 1, 21, 0)).toISOString() }),
    dailyBars: async () => ({}),
    latestPrices: async (symbols) => Object.fromEntries(symbols.filter((s) => state.prices[s]).map((s) => [s, { price: state.prices[s], at: state.now.getTime() }])),
    placeOrder: async (req) => { placed.push(req); return add({ id: `o${placed.length}`, symbol: req.symbol, qty: String(req.qty), client_order_id: req.clientOrderId }); },
    placeStopOrder: async (req) => { stops.push(req); return add({ id: `s${stops.length}`, symbol: req.symbol, qty: String(req.qty), client_order_id: req.clientOrderId }); },
    openOrders: async () => [...orders.values()].filter((o) => !["filled", "canceled", "expired", "rejected"].includes(o.status)),
    order: async (id) => orders.get(id)!,
    orderByClientId: async () => null,
    cancelOrder: async (id) => { cancelled.push(id); const o = orders.get(id); if (o && o.status !== "filled") o.status = "canceled"; },
  };
  const fill = (id: string, price: number) => Object.assign(orders.get(id)!, { status: "filled", filled_qty: orders.get(id)!.qty, filled_avg_price: String(price) });
  return { broker, placed, stops, cancelled, fill, state, orders };
}

const said: string[] = [];
async function ctx(f: ReturnType<typeof fake>, mode: "paper" | "live", now = at(0)): Promise<EngineCtx> {
  return { db: env.DB, broker: f.broker, now, mode, enabled: true, settings: await getSettings(env.DB), bookEquityCents: 250_000, notify: async (_k, text) => { said.push(text); } };
}
const tick = async (f: ReturnType<typeof fake>, mode: "paper" | "live", now: Date) => { f.state.now = now; await runTrading(await ctx(f, mode, now)); };
const trades = async () => (await env.DB.prepare("SELECT * FROM trades ORDER BY id").all<any>()).results;
const set = (key: string, value: unknown) => env.DB.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)").bind(key, JSON.stringify(value)).run();
const plan = (sleeve: string, symbol = "JETS") => ({ symbol, sleeve, dataAgeDays: 0, stopPct: 0.08, maxHoldDays: 10, label: "test", signal: {} });
const openTrade = (fields: Record<string, unknown>) => {
  const row = { mode: "paper", shadow: 0, sleeve: "rule_c", symbol: "JETS", side: "long", qty: 1, entry_cents: 10000, stop_cents: 9200, status: "open", opened_at: at(-60 * 24).toISOString(), created_at: at(-60 * 24).toISOString(), notional_cents: 10000, stop_pct: 0.08, max_hold_days: 10, ...fields };
  const keys = Object.keys(row);
  return env.DB.prepare(`INSERT INTO trades (${keys.join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`).bind(...Object.values(row)).run();
};

beforeEach(async () => {
  said.length = 0;
  await env.DB.batch([env.DB.prepare("DELETE FROM trades"), env.DB.prepare("DELETE FROM events"), env.DB.prepare("DELETE FROM settings WHERE key = 'scan'"), env.DB.prepare("UPDATE settings SET value = 'false' WHERE key IN ('paused', 'kill_switch_tripped')")]);
  await set("sleeves", { rule_c: true, news_bet: true, rule_c_stocks: true, rule_c_short: true, candles: true });
  await set("broker_stops", true);
  // Stop the morning scan from buying anything: these tests are about what happens to trades already open.
  await set("scan", { date: TODAY, next: 9999, marketUp: false });
});

describe("live mode is held to the ramp stage", () => {
  it("caps the bet and open positions at stage 1, whatever the settings say", async () => {
    const settings = { ramp_stage: 1, position_cents: 50_000, max_open: 16 };
    expect(sizeLimits({ mode: "live", settings })).toEqual({ betCents: 10_000, maxOpen: 2 });
    expect(sizeLimits({ mode: "paper", settings })).toEqual({ betCents: 50_000, maxOpen: 16 });
    expect(sizeLimits({ mode: "live", settings: { ramp_stage: 1, position_cents: 5_000, max_open: 1 } })).toEqual({ betCents: 5_000, maxOpen: 1 });
  });
});

describe("live mode only puts money behind tested rules", () => {
  it("sends a real order for the tested ETF dip rule", async () => {
    const f = fake({ JETS: 100 });
    const res = await enter(await ctx(f, "live"), plan("rule_c"), 100);
    expect(res.placed).toBe(true);
    expect(f.placed.length).toBe(1);
    const [t] = await trades();
    expect(t).toMatchObject({ shadow: 0, mode: "live", status: "pending_entry" });
  });

  it("turns an untested rule's bet into a shadow bet: recorded, no order", async () => {
    const f = fake({ F: 20 });
    for (const sleeve of ["rule_c_stocks", "candles", "news_bet"]) await env.DB.prepare("DELETE FROM trades").run(), await enter(await ctx(f, "live"), plan(sleeve, "F"), 20);
    expect(f.placed).toEqual([]);
    const [t] = await trades();
    expect(t).toMatchObject({ shadow: 1, mode: "live", status: "open", symbol: "F", entry_cents: 2000, stop_cents: 1840 });
    expect(said.at(-1)).toContain("SHADOW buy (no order, untested rule): F");
  });

  it("closes a shadow bet at the market price when its stop is hit, with no order", async () => {
    await openTrade({ mode: "live", shadow: 1, sleeve: "rule_c_stocks", symbol: "F", qty: 5, entry_cents: 2000, stop_cents: 1840 });
    const f = fake({ F: 18.3 });
    await tick(f, "live", at(1));
    expect(f.placed).toEqual([]);
    expect(f.stops).toEqual([]); // shadow bets never get a stop order either
    const [t] = await trades();
    expect(t).toMatchObject({ status: "closed", exit_reason: "stop", exit_cents: 1830, pnl_cents: -850 });
  });

  it("uses the paper rules unchanged in paper mode", async () => {
    const f = fake({ F: 20 });
    await enter(await ctx(f, "paper"), plan("rule_c_stocks", "F"), 20);
    expect(f.placed.length).toBe(1); // paper money: untested rules still trade, that's how they get tested
    const [t] = await trades();
    expect(t).toMatchObject({ shadow: 0, mode: "paper" });
  });
});

describe("stop orders at Alpaca", () => {
  it("places today's stop order for an open trade, once", async () => {
    await openTrade({});
    const f = fake({ JETS: 101 });
    await tick(f, "paper", at(1));
    await tick(f, "paper", at(2));
    expect(f.stops).toEqual([{ symbol: "JETS", qty: 1, side: "sell", stopPrice: 92, clientOrderId: expect.stringContaining(`-${TODAY}`) }]);
    const [t] = await trades();
    expect(t).toMatchObject({ stop_order_id: "s1", stop_order_day: TODAY });
  });

  it("lets Alpaca's stop do the selling, then records the fill", async () => {
    await openTrade({});
    const f = fake({ JETS: 101 });
    await tick(f, "paper", at(1));
    f.state.prices.JETS = 91.5; // through the stop: Alpaca's order is working, so the bot must not sell too
    await tick(f, "paper", at(2));
    expect(f.placed).toEqual([]);
    f.fill("s1", 91.8);
    await tick(f, "paper", at(3));
    const [t] = await trades();
    expect(t).toMatchObject({ status: "closed", exit_reason: "stop", exit_cents: 9180, pnl_cents: -820, exit_order_id: "s1" });
    expect(said.at(-1)).toContain("Reason: stop (Alpaca's stop order)");
  });

  it("cancels the stop before any other exit, then sells", async () => {
    await openTrade({});
    const f = fake({ JETS: 101 });
    await tick(f, "paper", at(1));
    await env.DB.prepare("UPDATE trades SET close_requested = 1").run();
    await tick(f, "paper", at(2));
    expect(f.cancelled).toEqual(["s1"]);
    expect(f.placed.map((p) => p.side)).toEqual(["sell"]);
    const [t] = await trades();
    expect(t).toMatchObject({ status: "pending_exit", exit_reason: "manual", stop_order_id: null });
  });

  it("records the stop as the exit if it filled while being cancelled", async () => {
    await openTrade({});
    const f = fake({ JETS: 101 });
    await tick(f, "paper", at(1));
    f.fill("s1", 92);
    f.state.prices.JETS = 92;
    await env.DB.prepare("UPDATE trades SET close_requested = 1, stop_order_id = 's1'").run();
    // The fill is seen first, from the order lookup: no second sale.
    await tick(f, "paper", at(2));
    expect(f.placed).toEqual([]);
    const [t] = await trades();
    expect(t).toMatchObject({ status: "closed", exit_reason: "stop", pnl_cents: -800 });
  });

  it("keeps the bot's own stop when Alpaca refuses the stop order, and does not retry it all day", async () => {
    await openTrade({});
    const f = fake({ JETS: 101 });
    f.broker.placeStopOrder = async () => { throw new Error("fractional stop orders not allowed"); };
    await tick(f, "paper", at(1));
    await tick(f, "paper", at(2));
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM events WHERE kind = 'stop_order_failed'").first<{ n: number }>())!.n).toBe(1);
    f.state.prices.JETS = 91;
    await tick(f, "paper", at(3));
    expect(f.placed.map((p) => p.side)).toEqual(["sell"]); // the bot's own stop sold it
  });

  it("does nothing with stop orders when the setting is off", async () => {
    await set("broker_stops", false);
    await openTrade({});
    const f = fake({ JETS: 101 });
    await tick(f, "paper", at(1));
    expect(f.stops).toEqual([]);
  });
});
