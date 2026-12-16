import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import type { AlpacaNewsItem, AlpacaOrder, Bar, OrderRequest } from "../src/lib/alpaca";
import { getSettings } from "../src/lib/db";
import { runTrading, type Broker } from "../src/lib/engine";
import { pollNews } from "../src/lib/news";
import { eastern, easternDayStart, easternWeekStart } from "../src/lib/time";

// Tuesday Dec 1, 2026. 9:50 AM Eastern is 14:50 UTC: 20 minutes after the open.
const T0 = Date.UTC(2026, 11, 1, 14, 50);
const min = (n: number) => new Date(T0 + n * 60_000);

/** `n` weekday bars ending on `last`, rising a little each day, then `tail` applied to the final closes. */
function bars(last: string, tail: number[] = [], n = 260): Bar[] {
  const out: Bar[] = [];
  const d = new Date(`${last}T00:00:00Z`);
  while (out.length < n) {
    if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) out.unshift({ t: d.toISOString().slice(0, 10), o: 0, h: 0, l: 0, c: 0 });
    d.setUTCDate(d.getUTCDate() - 1);
  }
  out.forEach((b, k) => {
    const c = 100 + k * 0.1;
    Object.assign(b, { o: c, h: c + 0.5, l: c - 0.5, c });
  });
  tail.forEach((c, k) => {
    const b = out[n - tail.length + k];
    Object.assign(b, { o: c, h: c + 0.5, l: c - 0.5, c });
  });
  return out;
}
const UP = (last = "2026-11-30") => bars(last);
const DIP = (last = "2026-11-30") => bars(last, [125.5, 125, 124.5]); // three down closes, still far above the 200-day average

function fakeBroker(o: { open?: boolean; bars: Record<string, Bar[]>; prices: Record<string, number>; priceAgeMin?: number }) {
  const state = { now: new Date(T0), open: o.open ?? true, prices: { ...o.prices }, priceAgeMin: o.priceAgeMin ?? 0, bars: o.bars };
  const orders = new Map<string, AlpacaOrder>();
  const placed: OrderRequest[] = [];
  const broker: Broker = {
    clock: async () => ({ is_open: state.open, next_open: "", next_close: new Date(Date.UTC(2026, 11, 1, 21, 0)).toISOString() }),
    dailyBars: async (symbols) => Object.fromEntries(symbols.map((s) => [s, state.bars[s] ?? []])),
    latestPrices: async (symbols) =>
      Object.fromEntries(symbols.filter((s) => state.prices[s]).map((s) => [s, { price: state.prices[s], at: state.now.getTime() - state.priceAgeMin * 60_000 }])),
    placeOrder: async (req) => {
      placed.push(req);
      const order: AlpacaOrder = { id: `o${placed.length}`, client_order_id: req.clientOrderId, status: "new", symbol: req.symbol, qty: String(req.qty), filled_qty: "0", filled_avg_price: null };
      orders.set(order.id, order);
      return order;
    },
    order: async (id) => orders.get(id)!,
    orderByClientId: async (cid) => [...orders.values()].find((x) => x.client_order_id === cid) ?? null,
    cancelOrder: async (id) => {
      orders.get(id)!.status = "canceled";
    },
  };
  const fill = (id: string, price: number) => Object.assign(orders.get(id)!, { status: "filled", filled_qty: orders.get(id)!.qty, filled_avg_price: String(price) });
  return { broker, state, orders, placed, fill };
}

const said: { kind: string; text: string }[] = [];
async function tick(f: ReturnType<typeof fakeBroker>, now: Date, enabled = true) {
  f.state.now = now;
  await runTrading({
    db: env.DB, broker: f.broker, now, mode: "paper", enabled,
    settings: await getSettings(env.DB), bookEquityCents: 250_000,
    notify: async (kind, text) => void said.push({ kind, text }),
  });
}
const trades = async () => (await env.DB.prepare("SELECT * FROM trades ORDER BY id").all<any>()).results;
const events = async (kind: string) => (await env.DB.prepare("SELECT detail FROM events WHERE kind = ?").bind(kind).all<{ detail: string }>()).results.map((r) => JSON.parse(r.detail));

beforeEach(async () => {
  said.length = 0;
  await env.DB.batch([
    env.DB.prepare("DELETE FROM trades"),
    env.DB.prepare("DELETE FROM events"),
    env.DB.prepare("DELETE FROM headlines"),
    env.DB.prepare("DELETE FROM settings WHERE key IN ('scan', 'news_cursors')"),
    env.DB.prepare("UPDATE settings SET value = 'false' WHERE key IN ('paused', 'kill_switch_tripped')"),
  ]);
});

const market = (extra: Record<string, Bar[]> = {}) => ({ SPY: UP(), JETS: UP(), XLE: DIP(), XOP: UP(), ITB: UP(), KRE: UP(), ...extra });

/** Runs the first two ticks: the market check, then the first batch of five symbols. */
async function openXle(f: ReturnType<typeof fakeBroker>) {
  await tick(f, min(0));
  await tick(f, min(1));
  f.fill("o1", 124.6);
  await tick(f, min(2));
}

describe("time", () => {
  it("knows Eastern time in winter and summer", () => {
    expect(eastern(T0)).toEqual({ date: "2026-12-01", minutes: 590, sinceOpen: 20 });
    expect(eastern(Date.UTC(2026, 6, 1, 13, 30)).sinceOpen).toBe(0); // 9:30 AM EDT
    expect(easternDayStart(T0).toISOString()).toBe("2026-12-01T05:00:00.000Z");
    expect(easternWeekStart(T0).toISOString()).toBe("2026-11-30T05:00:00.000Z");
  });
});

describe("paper engine: entries", () => {
  it("checks the market first, then buys the dip on the next tick", async () => {
    const f = fakeBroker({ bars: market(), prices: { XLE: 124.5 } });
    await tick(f, min(0));
    expect(f.placed).toEqual([]);
    expect((await getSettings(env.DB)).scan).toEqual({ date: "2026-12-01", next: 0, marketUp: true, marketDown: false });

    await tick(f, min(1));
    expect(f.placed).toEqual([{ symbol: "XLE", qty: 0.803, side: "buy", limitPrice: 124.75, clientOrderId: expect.stringMatching(/^lm-paper-\d+-in$/) }]);
    const [t] = await trades();
    expect(t).toMatchObject({ symbol: "XLE", sleeve: "rule_c", status: "pending_entry", mode: "paper", broker_order_id: "o1" });
    expect(said).toEqual([]); // no alert until it actually fills
  });

  it("records the fill, sets the stop 8% under the fill price, and says so", async () => {
    const f = fakeBroker({ bars: market(), prices: { XLE: 124.5 } });
    await openXle(f);
    const [t] = await trades();
    expect(t).toMatchObject({ status: "open", entry_cents: 12460, stop_cents: 11463, qty: 0.803, notional_cents: 10005 });
    expect(said.map((s) => s.kind)).toEqual(["trade_opened"]);
    expect(said[0].text).toContain("BOUGHT 0.803 XLE at $124.60");
  });

  it("never buys the same symbol twice, even if the batch runs again", async () => {
    const f = fakeBroker({ bars: market(), prices: { XLE: 124.5 } });
    await tick(f, min(0));
    await tick(f, min(1));
    await env.DB.prepare("UPDATE settings SET value = ? WHERE key = 'scan'").bind(JSON.stringify({ date: "2026-12-01", next: 0, marketUp: true, marketDown: false })).run();
    await tick(f, min(2));
    expect(f.placed.length).toBe(1);
  });

  it("buys nothing when the broad market is below its 200-day average", async () => {
    const f = fakeBroker({ bars: market({ SPY: bars("2026-11-30", [50]) }), prices: { XLE: 124.5 } });
    for (let k = 0; k < 6; k++) await tick(f, min(k));
    expect(f.placed).toEqual([]);
  });

  it("buys nothing when the price data is days old", async () => {
    const f = fakeBroker({ bars: market({ SPY: UP("2026-11-20"), XLE: DIP("2026-11-20") }), prices: { XLE: 124.5 } });
    for (let k = 0; k < 6; k++) await tick(f, min(k));
    expect(f.placed).toEqual([]);
    expect((await events("scan_started"))[0].problem).toContain("stale");
  });

  it("refuses to buy while paused, and writes down why", async () => {
    await env.DB.prepare("UPDATE settings SET value = 'true' WHERE key = 'paused'").run();
    const f = fakeBroker({ bars: market(), prices: { XLE: 124.5 } });
    await tick(f, min(0));
    await tick(f, min(1));
    expect(f.placed).toEqual([]);
    expect(await events("entry_refused")).toEqual([{ symbol: "XLE", reasons: ["bot is paused"] }]);
  });

  it("refuses to buy when the master switch is off", async () => {
    const f = fakeBroker({ bars: market(), prices: { XLE: 124.5 } });
    await tick(f, min(0), false);
    await tick(f, min(1), false);
    expect(f.placed).toEqual([]);
  });

  it("skips a symbol whose latest price is stale", async () => {
    const f = fakeBroker({ bars: market(), prices: { XLE: 124.5 }, priceAgeMin: 40 });
    await tick(f, min(0));
    await tick(f, min(1));
    expect(f.placed).toEqual([]);
    expect(await events("entry_skipped")).toEqual([{ symbol: "XLE", reason: "no fresh price" }]);
  });

  it("opens at most 3 new trades in a day", async () => {
    await env.DB.prepare("UPDATE settings SET value = '3' WHERE key = 'max_new_trades_per_day'").run();
    const f = fakeBroker({ bars: { SPY: UP(), JETS: DIP(), XLE: DIP(), XOP: DIP(), ITB: DIP(), KRE: DIP() }, prices: { JETS: 124.5, XLE: 124.5, XOP: 124.5, ITB: 124.5, KRE: 124.5 } });
    await tick(f, min(0));
    await tick(f, min(1));
    expect(f.placed.map((p) => p.symbol)).toEqual(["JETS", "XLE", "XOP"]);
    expect((await events("entry_refused")).map((e) => e.reasons)).toEqual([["already opened 3 trades today"], ["already opened 3 trades today"]]);
  });

  it("does nothing while the market is closed or in the first 15 minutes", async () => {
    const closed = fakeBroker({ open: false, bars: market(), prices: { XLE: 124.5 } });
    await tick(closed, min(0));
    await tick(closed, min(1));
    const early = fakeBroker({ bars: market(), prices: { XLE: 124.5 } });
    await tick(early, min(-10));
    await tick(early, min(-9));
    expect([...closed.placed, ...early.placed]).toEqual([]);
    expect((await getSettings(env.DB)).scan).toBeUndefined();
  });

  it("cancels a buy that has not filled after 5 minutes and drops the trade", async () => {
    const f = fakeBroker({ bars: market(), prices: { XLE: 124.5 } });
    await tick(f, min(0));
    await tick(f, min(1));
    await tick(f, min(7)); // asks Alpaca to cancel
    await tick(f, min(8)); // sees the cancel
    expect((await trades())[0]).toMatchObject({ status: "cancelled", exit_reason: "unfilled" });
  });

  it("finds an order by its own ID when the Worker died before saving Alpaca's ID", async () => {
    const f = fakeBroker({ bars: market(), prices: { XLE: 124.5 } });
    await tick(f, min(0));
    await tick(f, min(1));
    await env.DB.prepare("UPDATE trades SET broker_order_id = NULL").run();
    f.fill("o1", 124.6);
    await tick(f, min(2));
    expect((await trades())[0]).toMatchObject({ status: "open", broker_order_id: "o1" });
  });
});

describe("paper engine: exits", () => {
  it("sells at the stop and books the loss", async () => {
    const f = fakeBroker({ bars: market(), prices: { XLE: 124.5 } });
    await openXle(f);
    f.state.prices.XLE = 114;
    await tick(f, min(3));
    expect(f.placed[1]).toMatchObject({ symbol: "XLE", side: "sell", qty: 0.803, limitPrice: 113.77 });
    f.fill("o2", 113.9);
    await tick(f, min(4));
    expect((await trades())[0]).toMatchObject({ status: "closed", exit_reason: "stop", exit_cents: 11390, pnl_cents: -859 });
    expect(said[1].text).toContain("SOLD XLE at $113.90: -$8.59");
  });

  it("keeps the stop working while paused", async () => {
    const f = fakeBroker({ bars: market(), prices: { XLE: 124.5 } });
    await openXle(f);
    await env.DB.prepare("UPDATE settings SET value = 'true' WHERE key = 'paused'").run();
    f.state.prices.XLE = 114;
    await tick(f, min(3));
    expect(f.placed[1]).toMatchObject({ side: "sell" });
  });

  it("sells the next morning once the close is back above its 5-day average", async () => {
    const f = fakeBroker({ bars: market(), prices: { XLE: 124.5 } });
    await openXle(f);
    // Wednesday: Tuesday closed at 127, above its 5-day average.
    const wed = (n: number) => new Date(T0 + 86_400_000 + n * 60_000);
    f.state.bars = market({ SPY: UP("2026-12-01"), XLE: bars("2026-12-01", [125.5, 125, 124.5, 127], 261) });
    f.state.prices.XLE = 127.2;
    await tick(f, wed(0));
    await tick(f, wed(1));
    expect(f.placed[1]).toMatchObject({ symbol: "XLE", side: "sell" });
    f.fill("o2", 127.1);
    await tick(f, wed(2));
    expect((await trades())[0]).toMatchObject({ status: "closed", exit_reason: "bounce", pnl_cents: 201 });
  });

  it("holds when the close is still under its 5-day average", async () => {
    const f = fakeBroker({ bars: market(), prices: { XLE: 124.5 } });
    await openXle(f);
    const wed = (n: number) => new Date(T0 + 86_400_000 + n * 60_000);
    f.state.bars = market({ SPY: UP("2026-12-01"), XLE: bars("2026-12-01", [125.5, 125, 124.5, 124], 261) });
    f.state.prices.XLE = 124;
    await tick(f, wed(0));
    await tick(f, wed(1));
    expect(f.placed.length).toBe(1);
  });

  it("sells near the close on the 10th trading day", async () => {
    const f = fakeBroker({ bars: market(), prices: { XLE: 124.5 } });
    await openXle(f);
    await env.DB.prepare("UPDATE trades SET opened_at = '2026-11-18T15:00:00.000Z'").run(); // 9 trading days before Dec 1
    await tick(f, new Date(Date.UTC(2026, 11, 1, 20, 0))); // an hour before the close: not yet
    expect(f.placed.length).toBe(1);
    await tick(f, new Date(Date.UTC(2026, 11, 1, 20, 50)));
    expect(f.placed[1]).toMatchObject({ side: "sell" });
    expect((await trades())[0].exit_reason).toBe("time");
  });

  it("goes back to holding and retries when a sell does not fill", async () => {
    const f = fakeBroker({ bars: market(), prices: { XLE: 124.5 } });
    await openXle(f);
    f.state.prices.XLE = 114;
    await tick(f, min(3));
    await tick(f, min(9)); // cancel requested
    await tick(f, min(10)); // back to open, and the stop check sends a new sell
    expect(f.placed.length).toBe(3);
    expect(f.placed[2].clientOrderId).not.toBe(f.placed[1].clientOrderId);
  });
});

describe("news poll", () => {
  const item = (id: number, headline: string, at: string, symbols = ["XOM"]): AlpacaNewsItem => ({ id, headline, source: "benzinga", url: `https://example.com/${id}`, symbols, created_at: at });
  const run = async (items: AlpacaNewsItem[]) => {
    const calls: { start: string }[] = [];
    const res = await pollNews({
      db: env.DB, now: new Date(T0), settings: await getSettings(env.DB),
      fetchNews: async (_s, _n, opts) => (calls.push(opts), items),
      notify: async (kind, text) => {
        said.push({ kind, text });
        await env.DB.prepare("INSERT INTO events (level, kind) VALUES ('info', ?)").bind(kind).run();
      },
    });
    return { res, calls };
  };

  it("stores matches, alerts on the alert tier, ignores the rest, and moves the cursor", async () => {
    const { res, calls } = await run([
      item(1, "OPEC+ agrees surprise production cut as crude oil slides", "2026-12-01T14:40:00Z"),
      item(2, "Exxon price target raised by analyst", "2026-12-01T14:41:00Z"),
      item(3, "Local bakery wins award", "2026-12-01T14:42:00Z"),
    ]);
    expect(calls[0].start).toBe("2026-12-01T12:50:00.000Z"); // first poll looks back two hours
    expect(res.seen).toBe(3);
    expect(res.stored).toBe(1);
    const rows = (await env.DB.prepare("SELECT dedupe_key, group_id, tier, symbols FROM headlines").all<any>()).results;
    expect(rows).toEqual([{ dedupe_key: "alpaca:1", group_id: "oil", tier: expect.any(String), symbols: '["XOM"]' }]);
    expect(Object.values((await getSettings(env.DB)).news_cursors as Record<string, string>)).toEqual(["2026-12-01T14:42:01.000Z"]);
    if (rows[0].tier === "alert") expect(said[0].text).toContain("OPEC+ agrees");
  });

  it("never stores or alerts the same headline twice", async () => {
    const one = [item(1, "OPEC+ agrees surprise production cut as crude oil slides", "2026-12-01T14:40:00Z")];
    await run(one);
    const before = said.length;
    const { res } = await run(one);
    expect(res.stored).toBe(0);
    expect(said.length).toBe(before);
  });
});
