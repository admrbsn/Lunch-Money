import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import type { AlpacaOrder, Bar, OrderRequest } from "../src/lib/alpaca";
import { getSettings, setStatus } from "../src/lib/db";
import { runTrading, scanList, type Broker } from "../src/lib/engine";
import { candleKind, isBullishEngulfing, isHammer, pulledBack, RULE_C_LIVE } from "../src/lib/rules";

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

const bar = (o: number, h: number, l: number, c: number): Bar => ({ t: "2026-11-30", o, h, l, c });

/** An uptrend that pulls back for five days, then a hammer that closes up (so it is not a third down close). */
function upPullbackThen(last: Bar): Bar[] {
  const b = series(10, 0.02, [15.2, 15.1, 15.0, 14.95, 14.9, 14.85, 14.9]);
  Object.assign(b[b.length - 1], { o: last.o, h: last.h, l: last.l, c: last.c });
  return b;
}
const HAMMER = bar(14.95, 15.0, 14.4, 14.98); // body 0.03, range 0.6, lower wick 0.55, upper 0.02

describe("candle shapes", () => {
  it("knows a hammer", () => {
    expect(isHammer(HAMMER)).toBe(true);
    expect(isHammer(bar(14.4, 15.0, 14.4, 14.98))).toBe(false); // big body, no lower wick
    expect(isHammer(bar(14.95, 15.4, 14.4, 14.98))).toBe(false); // long upper wick too
    expect(isHammer(bar(15, 15, 15, 15))).toBe(false); // no range at all
  });

  it("knows a bullish engulfing pair", () => {
    const red = bar(15.0, 15.1, 14.6, 14.7);
    expect(isBullishEngulfing([red, bar(14.65, 15.2, 14.6, 15.1)], 1)).toBe(true);
    expect(isBullishEngulfing([red, bar(14.8, 15.0, 14.7, 14.9)], 1)).toBe(false); // opens above the red close
    expect(isBullishEngulfing([bar(14.7, 15.1, 14.6, 15.0), bar(14.65, 15.2, 14.6, 15.1)], 1)).toBe(false); // the first day was green
  });

  it("needs a pullback first", () => {
    const b = upPullbackThen(HAMMER);
    expect(pulledBack(b, b.length - 1)).toBe(true);
    expect(candleKind(b, b.length - 1)).toBe("hammer");
    const rising = series(10, 0.02);
    Object.assign(rising[rising.length - 1], HAMMER, { t: rising[rising.length - 1].t });
    expect(candleKind(rising, rising.length - 1)).toBeNull();
  });
});

describe("the candle rule, live", () => {
  beforeEach(async () => {
    await env.DB.batch([env.DB.prepare("DELETE FROM trades"), env.DB.prepare("DELETE FROM events"), env.DB.prepare("UPDATE settings SET value = 'false' WHERE key IN ('paused', 'kill_switch_tripped')")]);
    await set("sleeves", { rule_c: true, news_bet: true, rule_c_stocks: true, rule_c_short: true, candles: true });
  });

  it("buys a hammer after a pullback under its own sleeve, with rule C's exits", async () => {
    const f = fake({ F: upPullbackThen(HAMMER) }, { F: 15.0 });
    await scanAt("F", "up");
    await tick(f, at(1));
    expect(f.placed[0]).toMatchObject({ symbol: "F", side: "buy" });
    const [t] = await trades();
    expect(t).toMatchObject({ symbol: "F", sleeve: "candles", side: "long", stop_pct: 0.08, max_hold_days: 10 });
    expect(t.label).toBe("Candle rule: a hammer after a pullback, in an uptrend");
  });

  it("stays quiet when its switch is off, or the market is not in an uptrend", async () => {
    await set("sleeves", { rule_c: true, news_bet: true, rule_c_stocks: true, rule_c_short: true, candles: false });
    const f = fake({ F: upPullbackThen(HAMMER) }, { F: 15.0 });
    await scanAt("F", "up");
    await tick(f, at(1));
    await set("sleeves", { rule_c: true, news_bet: true, rule_c_stocks: true, rule_c_short: true, candles: true });
    await scanAt("F", "down");
    await tick(f, at(2));
    expect(f.placed).toEqual([]);
  });

  it("leaves a stock to the dip rule when both would buy it", async () => {
    // Three down closes ending in a hammer: the dip rule fires, so the candle rule stays out.
    const b = series(10, 0.02, [15.2, 15.1, 15.0, 14.95, 14.9, 14.85, 14.8]);
    Object.assign(b[b.length - 1], { o: 14.78, h: 14.8, l: 14.3, c: 14.8 });
    const f = fake({ F: b }, { F: 14.8 });
    await scanAt("F", "up");
    await tick(f, at(1));
    expect(f.placed.length).toBe(1);
    const [t] = await trades();
    expect(t.sleeve).toBe("rule_c_stocks");
  });
});
