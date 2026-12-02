import { env, exports } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import type { AlpacaOrder, Bar, OrderRequest } from "../src/lib/alpaca";
import { runDailyCall, decidePending, type CallCtx } from "../src/lib/call";
import { parseCall, type ClaudeResult, type Packet } from "../src/lib/claude";
import { applyChanges, requestClose } from "../src/lib/controls";
import { getSettings } from "../src/lib/db";
import { runTrading } from "../src/lib/engine";
import type { TgUpdate } from "../src/lib/telegram";
import { pollTelegram } from "../src/lib/telegram-control";

const T0 = Date.UTC(2026, 11, 1, 14, 50); // Tuesday, 9:50 AM Eastern
const min = (n: number) => new Date(T0 + n * 60_000);
const CHAT = "9280407594";

function flatBars(last: string, closes: number[], n = 300): Bar[] {
  const out: Bar[] = [];
  const d = new Date(`${last}T00:00:00Z`);
  while (out.length < n) {
    if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) out.unshift({ t: d.toISOString().slice(0, 10), o: 100, h: 100, l: 100, c: 100 });
    d.setUTCDate(d.getUTCDate() - 1);
  }
  closes.forEach((c, k) => (out[n - closes.length + k].c = c));
  return out;
}

const said: { kind: string; text: string; buttons?: { text: string; data: string }[][] }[] = [];
const placed: OrderRequest[] = [];
const orders = new Map<string, AlpacaOrder>();
const sent: { text: string; buttons?: { text: string; data: string }[][] }[] = [];
let prices: Record<string, number> = {};

async function ctx(now: Date): Promise<CallCtx> {
  const history = flatBars("2026-11-30", [100, 105, 100, 100, 100, 100, 100, 105, 106, 107, 108, 109, 110, 110]);
  return {
    db: env.DB, now, mode: "paper", enabled: true, settings: await getSettings(env.DB), bookEquityCents: 250_000, anthropicKey: "k",
    notify: async (kind, text, _level, buttons) => void said.push({ kind, text, buttons }),
    broker: {
      clock: async () => ({ is_open: true, next_open: "", next_close: new Date(Date.UTC(2026, 11, 1, 21, 0)).toISOString() }),
      dailyBars: async (symbols) => Object.fromEntries(symbols.map((s) => [s, history])),
      latestPrices: async (symbols) => Object.fromEntries(symbols.map((s) => [s, { price: prices[s] ?? 110.1, at: now.getTime(), prevClose: 110 }])),
      placeOrder: async (req) => {
        placed.push(req);
        const o = { id: `o${placed.length}`, client_order_id: req.clientOrderId, status: "new", symbol: req.symbol, qty: String(req.qty), filled_qty: "0", filled_avg_price: null } as AlpacaOrder;
        orders.set(o.id, o);
        return o;
      },
      order: async (id) => orders.get(id)!,
      orderByClientId: async (cid) => [...orders.values()].find((o) => o.client_order_id === cid) ?? null,
      cancelOrder: async () => {},
      news: async () => [],
    },
    ask: async (_k, model, _d, packets: Packet[], maxPicks): Promise<ClaudeResult> => ({
      call: parseCall({ market_read: "m", candidates: packets.map((p) => ({ symbol: p.symbol, verdict: "buy", expected: "up", confidence: 4, reason: "r" })), picks: [{ symbol: "XOM", hold_days: 2, thesis: "Thesis here.", wrong_if: "Wrong here." }] }, packets.map((p) => p.symbol), maxPicks),
      model, inputTokens: 10, outputTokens: 10,
    }),
  };
}
const fill = (id: string, price: number) => Object.assign(orders.get(id)!, { status: "filled", filled_qty: orders.get(id)!.qty, filled_avg_price: String(price) });

/** Runs one Telegram pass with the given incoming updates. */
async function telegram(updates: TgUpdate[], now = min(20), entriesOpen = true) {
  const c = await ctx(now);
  return pollTelegram({
    ...c, chatId: CHAT, entriesOpen,
    tg: { updates: async () => updates, send: async (text, _chat, buttons) => void sent.push({ text, buttons }), answer: async () => true },
  });
}
const msg = (id: number, text: string, chat = Number(CHAT)): TgUpdate => ({ update_id: id, message: { chat: { id: chat, type: "private" }, text } });
const tap = (id: number, data: string, chat = Number(CHAT)): TgUpdate => ({ update_id: id, callback_query: { id: `c${id}`, data, from: { id: chat }, message: { chat: { id: chat, type: "private" } } } });
const setting = async (key: string) => (await getSettings(env.DB))[key];

beforeEach(async () => {
  said.length = 0; placed.length = 0; sent.length = 0; orders.clear(); prices = { XOM: 115.5 };
  await env.DB.batch([
    env.DB.prepare("DELETE FROM trades"), env.DB.prepare("DELETE FROM events"), env.DB.prepare("DELETE FROM calls"), env.DB.prepare("DELETE FROM call_days"), env.DB.prepare("DELETE FROM headlines"),
    env.DB.prepare("DELETE FROM settings WHERE key IN ('call', 'graded', 'scan', 'pending_bets')"),
    env.DB.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('paused', 'false'), ('kill_switch_tripped', 'false'), ('approve_news_bets', 'false'), ('position_cents', '10000'), ('max_open', '10'), ('telegram_offset', '100'), ('sleeves', '{\"rule_c\":true,\"news_bet\":true}')"),
  ]);
});

describe("editing settings", () => {
  it("saves valid changes and writes them to the history", async () => {
    const r = await applyChanges(env.DB, { position_cents: 15000, max_open: 6, approve_news_bets: true }, "the dashboard");
    expect(r).toEqual({ applied: ["position_cents", "max_open", "approve_news_bets"], errors: [] });
    expect(await setting("position_cents")).toBe(15000);
    expect(await setting("approve_news_bets")).toBe(true);
    const h = await env.DB.prepare("SELECT reason FROM config_history WHERE key = 'max_open' ORDER BY id DESC").first<{ reason: string }>();
    expect(h?.reason).toBe("changed from the dashboard");
  });

  it("saves nothing if any change is out of bounds or not editable", async () => {
    const r = await applyChanges(env.DB, { position_cents: 15000, max_open: 500, starting_capital_cents: 1 }, "the dashboard");
    expect(r.applied).toEqual([]);
    expect(r.errors).toEqual(["Max open positions must be a whole number from 1 to 20", "starting_capital_cents cannot be changed here"]);
    expect(await setting("position_cents")).toBe(10000);
  });

  it("switches one kind of bet off without touching the other", async () => {
    await applyChanges(env.DB, { news_bets_on: false }, "the dashboard");
    expect(await setting("sleeves")).toEqual({ rule_c: true, news_bet: false });
  });

  it("uses the edited bet size for the next buy", async () => {
    await applyChanges(env.DB, { position_cents: 20000 }, "the dashboard");
    for (let k = 0; k < 6; k++) await runDailyCall(await ctx(min(k)));
    expect(placed[0]).toMatchObject({ symbol: "XOM", qty: 1.731 }); // $200 at $115.50
  });

  it("is reachable from the dashboard's own pages and refused from any other site", async () => {
    const post = (origin?: string) => exports.default.fetch("http://example.com/api/settings", { method: "POST", headers: { "content-type": "application/json", ...(origin ? { origin } : {}) }, body: JSON.stringify({ changes: { max_open: 7 } }) });
    expect((await post("https://evil.example")).status).toBe(403);
    expect(await setting("max_open")).toBe(10);
    expect((await post("http://example.com")).status).toBe(200);
    expect(await setting("max_open")).toBe(7);
    expect((await exports.default.fetch("http://example.com/api/settings", { method: "POST", headers: { origin: "http://example.com" }, body: JSON.stringify({ changes: { max_open: 99 } }) })).status).toBe(400);
  });
});

describe("selling by hand", () => {
  async function openXom() {
    for (let k = 0; k < 6; k++) await runDailyCall(await ctx(min(k)));
    fill("o1", 115.6);
    await runTrading(await ctx(min(7)));
    return (await env.DB.prepare("SELECT id FROM trades").first<{ id: number }>())!.id;
  }

  it("sells an open position on the next pass, and the alert carries a Sell button", async () => {
    const id = await openXom();
    expect(said.find((s) => s.kind === "trade_opened")!.buttons).toEqual([[{ text: "Sell XOM now", data: `sell:${id}` }]]);
    expect(await requestClose(env.DB, "paper", id)).toEqual({ ok: true, symbol: "XOM" });
    await runTrading(await ctx(min(8)));
    expect(placed[1]).toMatchObject({ symbol: "XOM", side: "sell" });
    fill("o2", 116);
    await runTrading(await ctx(min(9)));
    expect(await env.DB.prepare("SELECT status, exit_reason FROM trades").first()).toEqual({ status: "closed", exit_reason: "manual" });
  });

  it("refuses to sell something that is not open", async () => {
    expect(await requestClose(env.DB, "paper", 999)).toEqual({ ok: false, reason: "no such position" });
    const id = await openXom();
    await requestClose(env.DB, "paper", id);
    await runTrading(await ctx(min(8)));
    expect((await requestClose(env.DB, "paper", id)).reason).toBe("already being sold");
  });
});

describe("Telegram buttons", () => {
  it("skips the backlog on its first run", async () => {
    await env.DB.prepare("DELETE FROM settings WHERE key = 'telegram_offset'").run();
    expect(await telegram([msg(41, "/pause"), msg(42, "hello")])).toBe(0);
    expect(await setting("telegram_offset")).toBe(43);
    expect(await setting("paused")).toBe(false);
  });

  it("pauses and resumes on command, and remembers where it got to", async () => {
    await telegram([msg(100, "/pause")]);
    expect(await setting("paused")).toBe(true);
    expect(await setting("telegram_offset")).toBe(101);
    expect(sent[0].buttons).toEqual([[{ text: "Resume", data: "resume" }]]);
    await telegram([tap(101, "resume")]);
    expect(await setting("paused")).toBe(false);
  });

  it("ignores anyone who is not the owner", async () => {
    await telegram([msg(100, "/pause", 111), tap(101, "pause", 222)]);
    expect(await setting("paused")).toBe(false);
    expect(sent).toEqual([]);
    expect(await setting("telegram_offset")).toBe(102);
  });

  it("reports status with the right buttons, and resets a tripped kill switch only when asked", async () => {
    await env.DB.prepare("UPDATE settings SET value = 'true' WHERE key = 'kill_switch_tripped'").run();
    await telegram([msg(100, "/status")]);
    expect(sent[0].text).toContain("KILL SWITCH TRIPPED (paper)");
    expect(sent[0].buttons![0]).toEqual([{ text: "Reset kill switch", data: "reset_kill" }]);
    await telegram([tap(101, "reset_kill")]);
    expect(await setting("kill_switch_tripped")).toBe(false);
    expect(await setting("paused")).toBe(true); // stays paused until resumed
  });

  it("lists positions with a Sell button each, and a tap sells", async () => {
    for (let k = 0; k < 6; k++) await runDailyCall(await ctx(min(k)));
    fill("o1", 115.6);
    await runTrading(await ctx(min(7)));
    await telegram([msg(100, "/positions")]);
    expect(sent[0].text).toContain("XOM: holding");
    const data = sent[0].buttons![0][0].data;
    await telegram([tap(101, data)]);
    expect(sent[1].text).toContain("Selling XOM.");
    expect((await env.DB.prepare("SELECT close_requested FROM trades").first<{ close_requested: number }>())!.close_requested).toBe(1);
  });

  it("answers anything else with the list of commands", async () => {
    await telegram([msg(100, "what")]);
    expect(sent[0].text).toContain("/status");
  });
});

describe("approving news bets", () => {
  async function callWithApprovals() {
    await env.DB.prepare("UPDATE settings SET value = 'true' WHERE key = 'approve_news_bets'").run();
    for (let k = 0; k < 6; k++) await runDailyCall(await ctx(min(k)));
  }

  it("holds each pick for a tap instead of buying", async () => {
    await callWithApprovals();
    expect(placed).toEqual([]);
    const ask = said.find((s) => s.kind === "bet_waiting")!;
    expect(ask.text).toContain("APPROVE? BUY XOM, target +4.0%, stop -5.0%, 2 days at most.");
    expect(ask.buttons).toEqual([[{ text: "Approve XOM", data: "approve:2026-12-01:XOM" }, { text: "Skip", data: "skip:2026-12-01:XOM" }]]);
  });

  it("buys on Approve, once, even if tapped twice", async () => {
    await callWithApprovals();
    await telegram([tap(100, "approve:2026-12-01:XOM")], min(20));
    await telegram([tap(101, "approve:2026-12-01:XOM")], min(21));
    expect(placed.length).toBe(1);
    expect(sent[0].text).toBe("Approved XOM. Buy order sent (paper).");
    expect(sent[1].text).toBe("XOM was already approved.");
    expect((await env.DB.prepare("SELECT bought FROM call_days").first<{ bought: string }>())!.bought).toBe("XOM");
  });

  it("does not buy on Skip, when it has expired, or while the market is shut", async () => {
    await callWithApprovals();
    await telegram([tap(100, "approve:2026-12-01:XOM")], min(20), false);
    expect(sent[0].text).toContain("not open for new bets");
    expect(await decidePending(await ctx(min(200)), "2026-12-01:XOM", true, true)).toContain("XOM expired");
    expect(placed).toEqual([]);

    await env.DB.prepare("DELETE FROM settings WHERE key IN ('call', 'pending_bets')").run();
    await env.DB.batch([env.DB.prepare("DELETE FROM calls"), env.DB.prepare("DELETE FROM call_days")]);
    for (let k = 0; k < 6; k++) await runDailyCall(await ctx(min(k)));
    await telegram([tap(101, "skip:2026-12-01:XOM")], min(20));
    expect(sent.at(-1)!.text).toContain("Skipped XOM.");
    expect(placed).toEqual([]);
  });
});
