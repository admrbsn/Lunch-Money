import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import type { AlpacaOrder, OrderRequest } from "../src/lib/alpaca";
import { buildPrompt, parseCall, type Packet } from "../src/lib/claude";
import { getSettings } from "../src/lib/db";
import { enter, runTrading, type Broker, type EngineCtx, type EntryPlan } from "../src/lib/engine";
import { checkEntry, type GuardLimits, type GuardState } from "../src/lib/guardrails";

// Tuesday Dec 1, 2026, 10:30 AM Eastern.
const T0 = Date.UTC(2026, 11, 1, 15, 30);
const at = (minutes: number) => new Date(T0 + minutes * 60_000);

function fake(o: { equity?: string; borrow?: boolean; canAsk?: boolean } = {}) {
  const orders = new Map<string, AlpacaOrder>();
  const placed: OrderRequest[] = [];
  const state = { now: at(0), prices: {} as Record<string, number> };
  const broker: Broker = {
    clock: async () => ({ is_open: true, next_open: "", next_close: new Date(Date.UTC(2026, 11, 1, 21, 0)).toISOString() }),
    dailyBars: async () => ({}),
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
    ...(o.canAsk === false ? {} : {
      account: async () => ({ equity: o.equity ?? "100000", shorting_enabled: true }),
      asset: async () => ({ tradable: true, shortable: o.borrow ?? true, easy_to_borrow: o.borrow ?? true }),
    }),
  };
  const fill = (id: string, price: number) => Object.assign(orders.get(id)!, { status: "filled", filled_qty: orders.get(id)!.qty, filled_avg_price: String(price) });
  return { broker, placed, fill, state };
}

const said: string[] = [];
async function ctx(f: ReturnType<typeof fake>, now = at(0)): Promise<EngineCtx> {
  f.state.now = now;
  return { db: env.DB, broker: f.broker, now, mode: "paper", enabled: true, settings: await getSettings(env.DB), bookEquityCents: 250_000, notify: async (_k, text) => void said.push(text) };
}
const plan = (symbol: string): EntryPlan => ({ symbol, side: "short", sleeve: "news_bet", dataAgeDays: 0, stopPct: 0.05, maxHoldDays: 2, label: "News bet (short)", signal: {} });
const trade = async () => (await env.DB.prepare("SELECT * FROM trades ORDER BY id DESC LIMIT 1").first<any>())!;
const shortsOn = (on: boolean) => env.DB.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('shorts_on', ?)").bind(String(on)).run();

describe("shorting", () => {
  beforeEach(async () => {
    said.length = 0;
    await env.DB.batch([
      env.DB.prepare("DELETE FROM trades"), env.DB.prepare("DELETE FROM events"),
      env.DB.prepare("UPDATE settings SET value = 'false' WHERE key IN ('paused', 'kill_switch_tripped')"),
      env.DB.prepare("UPDATE settings SET value = '3' WHERE key = 'news_bets_per_day'"),
    ]);
    await shortsOn(true);
  });

  it("is off until switched on", async () => {
    await shortsOn(false);
    const f = fake();
    const res = await enter(await ctx(f), plan("F"), 12);
    expect(res).toEqual({ placed: false, reasons: ["shorting is switched off"] });
    expect(f.placed.length).toBe(0);
  });

  it("sells whole shares to open, with the stop above the price", async () => {
    const f = fake();
    const res = await enter(await ctx(f), plan("F"), 12);
    expect(res.placed).toBe(true);
    expect(f.placed[0]).toMatchObject({ symbol: "F", side: "sell", qty: 8 }); // $100 / $12 = 8.3, so 8 shares
    expect(f.placed[0].limitPrice).toBeLessThan(12);
    const t = await trade();
    expect(t.side).toBe("short");
    expect(t.stop_cents).toBe(1260);
  });

  it("refuses a stock whose single share is far bigger than the bet", async () => {
    const f = fake();
    const res = await enter(await ctx(f), plan("AAPL"), 280);
    expect(res.placed).toBe(false);
    expect(res.reasons![0]).toContain("shorts need whole shares");
    // One share a little over the bet size is fine.
    expect((await enter(await ctx(f), plan("AMD"), 140)).placed).toBe(true);
    expect(f.placed[0].qty).toBe(1);
  });

  it("refuses when the shares cannot be borrowed, the broker cannot be asked, or the account is too small", async () => {
    expect((await enter(await ctx(fake({ borrow: false })), plan("F"), 12)).reasons).toEqual(["F cannot be borrowed to short right now"]);
    expect((await enter(await ctx(fake({ canAsk: false })), plan("F"), 12)).reasons![0]).toContain("could not confirm F can be shorted");
    expect((await enter(await ctx(fake({ equity: "1500" })), plan("F"), 12)).reasons).toEqual(["account equity is under the shorting floor"]);
  });

  it("covers at the stop when the price rises, and books the loss", async () => {
    const f = fake();
    await enter(await ctx(f), plan("F"), 12);
    f.fill("o1", 12);
    await runTrading(await ctx(f, at(1)));
    expect(said.at(-1)).toContain("SHORTED 8 F at $12.00");
    expect((await trade()).stop_cents).toBe(1260);

    f.state.prices = { F: 12.3 }; // up, but under the stop
    await runTrading(await ctx(f, at(2)));
    expect((await trade()).status).toBe("open");

    f.state.prices = { F: 12.7 };
    await runTrading(await ctx(f, at(3)));
    expect(f.placed[1]).toMatchObject({ symbol: "F", side: "buy", qty: 8 });
    expect(f.placed[1].limitPrice).toBeGreaterThan(12.7);
    f.fill("o2", 12.7);
    await runTrading(await ctx(f, at(4)));
    const t = await trade();
    expect(t.status).toBe("closed");
    expect(t.exit_reason).toBe("stop");
    expect(t.pnl_cents).toBe(-560); // 8 shares, 70 cents against
    expect(said.at(-1)).toContain("COVERED F at $12.70: -$5.60 (-5.8%)");
  });

  it("books a profit when the price falls, and does not stop out on the way down", async () => {
    const f = fake();
    await enter(await ctx(f), plan("F"), 12);
    f.fill("o1", 12);
    await runTrading(await ctx(f, at(1)));
    f.state.prices = { F: 11 };
    await runTrading(await ctx(f, at(2)));
    expect((await trade()).status).toBe("open"); // a falling price is good news for a short

    await env.DB.prepare("UPDATE trades SET close_requested = 1").run();
    await runTrading(await ctx(f, at(3)));
    f.fill("o2", 11);
    await runTrading(await ctx(f, at(4)));
    const t = await trade();
    expect(t.pnl_cents).toBe(800);
    expect(said.at(-1)).toContain("COVERED F at $11.00: +$8.00 (8.3%)");
  });

  it("takes the win at the target: a long sells on the way up, a short covers on the way down", async () => {
    const f = fake();
    await enter(await ctx(f), { ...plan("F"), side: "long", stopPct: 0.03, targetPct: 0.04 }, 12);
    f.fill("o1", 12);
    await runTrading(await ctx(f, at(1)));
    expect(await trade()).toMatchObject({ stop_cents: 1164, target_cents: 1248 });
    expect(said.at(-1)).toContain("Target $12.48. Stop $11.64.");
    f.state.prices = { F: 12.4 };
    await runTrading(await ctx(f, at(2)));
    expect((await trade()).status).toBe("open"); // close, but not there
    f.state.prices = { F: 12.5 };
    await runTrading(await ctx(f, at(3)));
    expect(f.placed[1]).toMatchObject({ symbol: "F", side: "sell" });
    f.fill("o2", 12.5);
    await runTrading(await ctx(f, at(4)));
    expect(await trade()).toMatchObject({ status: "closed", exit_reason: "target" });

    await env.DB.prepare("DELETE FROM trades").run();
    const g = fake();
    await enter(await ctx(g), { ...plan("F"), targetPct: 0.04 }, 12);
    g.fill("o1", 12);
    await runTrading(await ctx(g, at(5)));
    expect((await trade()).target_cents).toBe(1152); // below the entry for a short
    g.state.prices = { F: 11.5 };
    await runTrading(await ctx(g, at(6)));
    expect(g.placed[1]).toMatchObject({ symbol: "F", side: "buy" });
    g.fill("o2", 11.5);
    await runTrading(await ctx(g, at(7)));
    expect(await trade()).toMatchObject({ status: "closed", exit_reason: "target", pnl_cents: 400 });
  });

  it("a trade with no target is never closed by one", async () => {
    const f = fake();
    await enter(await ctx(f), { ...plan("F"), side: "long" }, 12);
    f.fill("o1", 12);
    await runTrading(await ctx(f, at(1)));
    expect((await trade()).target_cents).toBeNull();
    f.state.prices = { F: 20 };
    await runTrading(await ctx(f, at(2)));
    expect((await trade()).status).toBe("open");
  });

  it("a long still works exactly as before", async () => {
    const f = fake();
    await enter(await ctx(f), { ...plan("F"), side: undefined }, 12);
    expect(f.placed[0]).toMatchObject({ side: "buy", qty: 8.333 });
    expect((await trade()).side).toBe("long");
  });
});

describe("shorting: guardrail and Claude's answer", () => {
  const state: GuardState = { enabled: true, paused: false, killSwitchTripped: false, marketOpen: true, minutesSinceOpen: 45, bookEquityCents: 250_000, accountEquityCents: 250_000, weekPnlCents: 0, openCount: 0, openNotionalCents: 0, newTradesToday: 0 };
  const limits: GuardLimits = { maxOpen: 2, maxNewPerDay: 3, weeklyLossLimitCents: 6000, shortFloorEquityCents: 210_000, openDelayMinutes: 15, allowedSymbols: ["F"], sleeves: { news_bet: true }, maxPositionCents: 15_000, shortsOn: false };
  const raw = (verdict: string, expected: string) => ({ market_read: "x", candidates: [{ symbol: "F", verdict, expected, confidence: 4, reason: "r" }], picks: [{ symbol: "F", hold_days: 2, thesis: "t", wrong_if: "w" }] });

  it("the guardrail refuses a short when the switch is off, whoever asks", () => {
    expect(checkEntry(state, limits, { symbol: "F", side: "short", sleeve: "news_bet", notionalCents: 9_600, dataAgeDays: 0 }).reasons).toEqual(["shorting is switched off"]);
    expect(checkEntry(state, { ...limits, shortsOn: true }, { symbol: "F", side: "short", sleeve: "news_bet", notionalCents: 9_600, dataAgeDays: 0 }).allowed).toBe(true);
    expect(checkEntry(state, limits, { symbol: "F", side: "long", sleeve: "news_bet", notionalCents: 9_600, dataAgeDays: 0 }).allowed).toBe(true);
  });

  it("drops a short pick when shorting is off, and keeps a consistent one when it is on", () => {
    expect(parseCall(raw("short", "down"), ["F"], 3, false).picks).toEqual([]);
    expect(parseCall(raw("short", "down"), ["F"], 3, false).candidates[0].verdict).toBe("pass");
    expect(parseCall(raw("short", "down"), ["F"], 3, true).picks).toEqual([{ symbol: "F", side: "short", targetPct: 0.04, stopPct: 0.05, holdDays: 2, thesis: "t", wrongIf: "w" }]);
    expect(parseCall(raw("short", "up"), ["F"], 3, true).picks).toEqual([]); // short but expecting a rise makes no sense
    expect(parseCall(raw("buy", "up"), ["F"], 3, true).picks[0].side).toBe("long");
  });

  it("tells Claude whether shorting is on", () => {
    const p = [{ symbol: "F" } as Packet];
    expect(buildPrompt("2026-12-01", p, 3, [], true)).toContain("Shorting is on");
    expect(buildPrompt("2026-12-01", p, 3)).toContain("Shorting is off: every pick is a buy.");
  });
});
