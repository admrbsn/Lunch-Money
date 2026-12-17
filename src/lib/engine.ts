// The paper trading engine: rule C entries, exits, and order tracking.
// It runs once a minute. Every step is safe to repeat, so a crash halfway never doubles an order.
// Nothing here decides whether the bot is on: the caller does that. Entries still pass every guardrail.

import type { AlpacaClock, AlpacaOrder, Bar, OrderRequest, PricePoint, StopOrderRequest } from "./alpaca";
import { logEvent, setStatus } from "./db";
import { checkEntry, tradingDaysHeld, type GuardLimits, type GuardState } from "./guardrails";
import { stageFor } from "./ramp";
import { CROWDED_DAYS_TO_COVER, loadShortInterest } from "./finra";
import { groupOf, sameGroup } from "./sectors";
import { crowdRisk, type SocialSnapshot } from "./social";
import { CANDLE_RULES, candleKind, fadeSignal, MECHANICAL_SLEEVES, TESTED_SLEEVES, pullbackSignal, RULE_C_LIVE as C, RULE_PARAMS, sma, STOCK_RULES } from "./rules";
import { eastern, easternDayStart, easternWeekStart } from "./time";

/** The parts of the Alpaca client the engine uses. Tests pass a fake. */
export interface Broker {
  clock(): Promise<AlpacaClock>;
  dailyBars(symbols: string[], start: string, end: string, feed?: "sip" | "iex"): Promise<Record<string, Bar[]>>;
  latestPrices(symbols: string[]): Promise<Record<string, PricePoint>>;
  placeOrder(req: OrderRequest): Promise<AlpacaOrder>;
  order(id: string): Promise<AlpacaOrder>;
  orderByClientId(clientOrderId: string): Promise<AlpacaOrder | null>;
  cancelOrder(id: string): Promise<void>;
  /** Stop orders held at Alpaca. Optional: without them the bot's own stop check is the only stop. */
  placeStopOrder?(req: StopOrderRequest): Promise<AlpacaOrder>;
  openOrders?(): Promise<AlpacaOrder[]>;
  /** Needed only for shorts: the account's real equity, and whether the stock can be borrowed. */
  account?(): Promise<{ equity: string; shorting_enabled?: boolean }>;
  asset?(symbol: string): Promise<{ tradable?: boolean; shortable?: boolean; easy_to_borrow?: boolean }>;
}

export interface EngineCtx {
  db: D1Database;
  broker: Broker;
  now: Date;
  mode: "paper" | "live";
  /** The master switch. Passed through to the guardrails. */
  enabled: boolean;
  settings: Record<string, unknown>;
  /** Starting capital plus realized profit and loss. */
  bookEquityCents: number;
  /** `buttons` adds tappable Telegram buttons under the message, one row per inner list. */
  notify(kind: string, text: string, level?: "info" | "warn" | "error", buttons?: Button[][]): Promise<unknown>;
}

interface TradeRow {
  id: number;
  sleeve: string;
  symbol: string;
  side: "long" | "short";
  qty: number;
  entry_cents: number | null;
  stop_cents: number | null;
  status: "pending_entry" | "open" | "pending_exit" | "closed" | "cancelled";
  broker_order_id: string | null;
  exit_order_id: string | null;
  exit_reason: string | null;
  order_sent_at: string | null;
  opened_at: string | null;
  pnl_cents: number | null;
  stop_pct: number | null;
  target_pct: number | null;
  target_cents: number | null;
  max_hold_days: number | null;
  label: string | null;
  close_requested: number;
  /** 1 = a shadow bet: recorded and scored, never sent to the broker. */
  shadow?: number;
  stop_order_id?: string | null;
  stop_order_day?: string | null;
}

export type Button = { text: string; data: string };

/** A request to open a position. Every one goes through the guardrails. */
export interface EntryPlan {
  symbol: string;
  sleeve: string;
  /** A short sells first and buys back later: it wins when the price falls. Left out means long. */
  side?: "long" | "short";
  /** Trading days since the newest data behind the decision. */
  dataAgeDays: number;
  /** Stop-loss distance from the fill price, as a fraction: under it for a long, over it for a short. */
  stopPct: number;
  /** Profit target as a fraction of the fill price: above it for a long, below it for a short. None means no target. */
  targetPct?: number;
  maxHoldDays: number;
  /** One line for the Telegram alert: why this was bought. */
  label: string;
  /** Saved with the trade: the values behind the decision. */
  signal: Record<string, unknown>;
  /** A fraction of the usual bet, for a bet with a wider stop: same dollars at risk. Left out means the full bet. */
  betScale?: number;
}

/**
 * Bet size and open-position limit. In live mode both are held to the ramp stage, whatever the settings
 * say: the settings can make a stage smaller, never bigger.
 */
export function sizeLimits(c: Pick<EngineCtx, "mode" | "settings">): { betCents: number; maxOpen: number } {
  const stage = stageFor(Number(c.settings.ramp_stage));
  const betCents = Number(c.settings.position_cents ?? stage.positionCents);
  const maxOpen = Number(c.settings.max_open ?? stage.maxOpen);
  return c.mode === "live" ? { betCents: Math.min(betCents, stage.positionCents), maxOpen: Math.min(maxOpen, stage.maxOpen) } : { betCents, maxOpen };
}

export interface EntryResult {
  placed: boolean;
  tradeId?: number;
  reasons?: string[];
}

interface ScanState {
  date: string;
  next: number;
  marketUp: boolean;
  /** The market is known to be below its 200-day average. Not the same as "not up": missing data is neither. */
  marketDown?: boolean;
}

/** Everything the daily scan covers: the rule C ETFs first, then the watched stocks, starting at a different stock each day so the same names are not always first in line. */
export function scanList(today: string): string[] {
  const stocks = STOCK_RULES.symbols;
  const day = Math.floor(Date.parse(`${today}T00:00:00Z`) / 86_400_000);
  const start = ((day * 37) % stocks.length + stocks.length) % stocks.length;
  return [...C.symbols, ...stocks.slice(start), ...stocks.slice(0, start)];
}

const money = (cents: number) => `${cents < 0 ? "-" : ""}$${(Math.abs(cents) / 100).toFixed(2)}`;
const signed = (cents: number) => (cents >= 0 ? "+" : "") + money(cents);
/** A short is whole shares, so it can come out bigger than the bet size. Past this multiple it is refused. */
export const SHORT_MAX_OVERSIZE = 1.5;
const DONE = ["filled", "canceled", "expired", "rejected", "done_for_day"];
const ACTIVE = "('pending_entry', 'open', 'pending_exit')";

const entryOrderId = (c: EngineCtx, id: number) => `lm-${c.mode}-${id}-in`;
const exitOrderId = (c: EngineCtx, t: TradeRow) => `lm-${c.mode}-${t.id}-out-${Math.floor(Date.parse(t.order_sent_at ?? "") / 1000)}`;

/** Returns true when the market is open and past the opening delay, so other entry logic may run too. */
export async function runTrading(c: EngineCtx): Promise<boolean> {
  await syncOrders(c);

  const clock = await c.broker.clock();
  if (!clock.is_open) return false;
  const minutesToClose = (Date.parse(clock.next_close) - c.now.getTime()) / 60_000;

  await manageExits(c, minutesToClose);

  const delay = Number(c.settings.open_delay_minutes ?? 15);
  if (eastern(c.now.getTime()).sinceOpen < delay) return false;
  await scanStep(c);
  return true;
}

// ---- 1. Orders already sent: did they fill? -------------------------------------------------

async function syncOrders(c: EngineCtx): Promise<void> {
  const { results } = await c.db
    .prepare("SELECT * FROM trades WHERE mode = ? AND shadow = 0 AND status IN ('pending_entry', 'pending_exit')")
    .bind(c.mode)
    .all<TradeRow>();
  const nowIso = c.now.toISOString();

  for (const t of results) {
    const isEntry = t.status === "pending_entry";
    const brokerId = isEntry ? t.broker_order_id : t.exit_order_id;
    const order = brokerId ? await c.broker.order(brokerId) : await c.broker.orderByClientId(isEntry ? entryOrderId(c, t.id) : exitOrderId(c, t));

    if (!order) {
      // The order never reached Alpaca. Entry: drop it. Exit: back to open, the exit check will try again.
      if (isEntry) await c.db.prepare("UPDATE trades SET status = 'cancelled', exit_reason = 'never_sent', closed_at = ? WHERE id = ?").bind(nowIso, t.id).run();
      else await c.db.prepare("UPDATE trades SET status = 'open', exit_order_id = NULL WHERE id = ?").bind(t.id).run();
      continue;
    }

    const filled = Number(order.filled_qty) || 0;
    const price = Number(order.filled_avg_price) || 0;
    const done = DONE.includes(order.status);

    if (!done) {
      const ageMin = (c.now.getTime() - Date.parse(t.order_sent_at ?? nowIso)) / 60_000;
      if (ageMin >= C.orderTimeoutMinutes) await c.broker.cancelOrder(order.id); // the next tick sees the result
      continue;
    }

    if (isEntry) {
      if (filled > 0 && price > 0) {
        const entryCents = Math.round(price * 100);
        const short = t.side === "short";
        const stopCents = Math.round(entryCents * (short ? 1 + (t.stop_pct ?? C.stopPct) : 1 - (t.stop_pct ?? C.stopPct)));
        const targetCents = t.target_pct ? Math.round(entryCents * (short ? 1 - t.target_pct : 1 + t.target_pct)) : null;
        const notional = Math.round(price * filled * 100);
        await c.db
          .prepare("UPDATE trades SET status = 'open', qty = ?, entry_cents = ?, stop_cents = ?, target_cents = ?, notional_cents = ?, broker_order_id = ?, opened_at = ? WHERE id = ?")
          .bind(filled, entryCents, stopCents, targetCents, notional, order.id, nowIso, t.id)
          .run();
        await c.notify("trade_opened", `${short ? "SHORTED" : "BOUGHT"} ${filled} ${t.symbol} at ${money(entryCents)} (${money(notional)}). ${t.label ?? "Dip rule: in an uptrend, down 3 days in a row"}.${targetCents ? ` Target ${money(targetCents)}.` : ""} Stop ${money(stopCents)}${short ? " (above the entry: a short loses when the price rises)" : ""}. ${c.mode.toUpperCase()}.`, "info", [[{ text: `${short ? "Cover" : "Sell"} ${t.symbol} now`, data: `sell:${t.id}` }]]);
      } else {
        await c.db.prepare("UPDATE trades SET status = 'cancelled', exit_reason = 'unfilled', broker_order_id = ?, closed_at = ? WHERE id = ?").bind(order.id, nowIso, t.id).run();
        await logEvent(c.db, "info", "entry_unfilled", { symbol: t.symbol, orderStatus: order.status });
      }
      continue;
    }

    // Exit order finished.
    if (filled > 0 && price > 0 && t.entry_cents !== null) {
      const dir = t.side === "short" ? -1 : 1; // a short makes money when the exit price is lower
      const part = Math.round((price * 100 - t.entry_cents) * filled * dir);
      const pnl = (t.pnl_cents ?? 0) + part;
      const left = Math.round((t.qty - filled) * 1e6) / 1e6;
      if (left <= 0) {
        const exitCents = Math.round(price * 100);
        await c.db
          .prepare("UPDATE trades SET status = 'closed', exit_cents = ?, pnl_cents = ?, exit_order_id = ?, closed_at = ? WHERE id = ?")
          .bind(exitCents, pnl, order.id, nowIso, t.id)
          .run();
        const days = t.opened_at ? tradingDaysHeld(new Date(t.opened_at), c.now) + 1 : 0;
        const pct = ((exitCents / t.entry_cents - 1) * 100 * dir).toFixed(1);
        await c.notify("trade_closed", `${dir < 0 ? "COVERED" : "SOLD"} ${t.symbol} at ${money(exitCents)}: ${signed(pnl)} (${pct}%), day ${days}. Reason: ${t.exit_reason}. ${c.mode.toUpperCase()}.`);
      } else {
        // Part of it sold. Keep the rest open; the exit check sells it on the next pass.
        await c.db.prepare("UPDATE trades SET status = 'open', qty = ?, pnl_cents = ?, exit_order_id = NULL WHERE id = ?").bind(left, pnl, t.id).run();
      }
    } else {
      await c.db.prepare("UPDATE trades SET status = 'open', exit_order_id = NULL WHERE id = ?").bind(t.id).run();
    }
  }
}

// ---- 2. Open positions: stop and time exits, checked every minute ---------------------------

async function manageExits(c: EngineCtx, minutesToClose: number): Promise<void> {
  const { results } = await c.db.prepare("SELECT * FROM trades WHERE mode = ? AND status = 'open'").bind(c.mode).all<TradeRow>();
  if (results.length === 0) return;
  const prices = await c.broker.latestPrices([...new Set(results.map((t) => t.symbol))]);
  const today = eastern(c.now.getTime()).date;
  const useStops = c.settings.broker_stops === true && !!c.broker.placeStopOrder && !!c.broker.openOrders;
  // One call for every stop still working at Alpaca. A stop missing from it either filled or ended.
  let working: Set<string> | null = null;
  if (useStops && results.some((t) => t.shadow !== 1 && t.stop_order_id)) {
    try {
      working = new Set((await c.broker.openOrders!()).map((o) => o.id));
    } catch {
      working = null; // unknown this minute: leave the stops alone and let the bot's own check stand
    }
  }

  for (const t of results) {
    const real = t.shadow !== 1;
    // A stop that left Alpaca's working list: did it fill? If so the trade is closed and done.
    let stopWorking = false;
    if (real && useStops && working && t.stop_order_id) {
      if (working.has(t.stop_order_id)) stopWorking = t.stop_order_day === today;
      else {
        const o = await c.broker.order(t.stop_order_id).catch(() => null);
        if (o && o.status === "filled") {
          await closeFromStop(c, t, o);
          continue;
        }
        if (o && !GONE.includes(o.status)) stopWorking = true; // still settling: check again next minute
        else await c.db.prepare("UPDATE trades SET stop_order_id = NULL WHERE id = ?").bind(t.id).run();
      }
    }
    const p = fresh(c, prices[t.symbol]);
    if (!p) {
      await logEvent(c.db, "warn", "stale_price", { symbol: t.symbol, tradeId: t.id });
      continue;
    }
    const held = t.opened_at ? tradingDaysHeld(new Date(t.opened_at), c.now) : 0;
    const maxHold = t.max_hold_days ?? C.maxHoldDays;
    const lastDay = held >= maxHold - 1 && minutesToClose <= C.timeExitMinutesBeforeClose;
    const cents = p.price * 100;
    const short = t.side === "short";
    const stopped = t.stop_cents !== null && (short ? cents >= t.stop_cents : cents <= t.stop_cents);
    // The quick win: the price reached the target set when the bet was made.
    const hitTarget = t.target_cents !== null && t.target_cents !== undefined && (short ? cents <= t.target_cents : cents >= t.target_cents);
    const reason = t.close_requested ? "manual" : stopped ? "stop" : hitTarget ? "target" : lastDay || held >= maxHold ? "time" : null;
    // Past the stop with Alpaca's stop order working: that order is already selling. Don't sell twice.
    if (reason === "stop" && stopWorking) continue;
    if (reason) {
      await exitTrade(c, t, reason, p.price);
      continue;
    }
    // No exit: make sure today's stop order is in place. Once a day: a rejected one is not retried until tomorrow.
    if (real && useStops && t.stop_cents && t.stop_order_day !== today && !stopWorking) await placeStop(c, t, today);
  }
}

/** Places today's stop order at Alpaca for an open trade. A failure is logged; the bot's own stop stays in force. */
async function placeStop(c: EngineCtx, t: TradeRow, today: string): Promise<void> {
  try {
    const o = await c.broker.placeStopOrder!({ symbol: t.symbol, qty: t.qty, side: t.side === "short" ? "buy" : "sell", stopPrice: (t.stop_cents as number) / 100, clientOrderId: `lm-stop-${c.mode}-${t.id}-${today}` });
    await c.db.prepare("UPDATE trades SET stop_order_id = ?, stop_order_day = ? WHERE id = ?").bind(o.id, today, t.id).run();
  } catch (err) {
    await c.db.prepare("UPDATE trades SET stop_order_day = ? WHERE id = ?").bind(today, t.id).run();
    await logEvent(c.db, "info", "stop_order_failed", { symbol: t.symbol, tradeId: t.id, text: `Alpaca did not take the stop order for ${t.symbol} (${(err as Error).message}). The bot's own stop check still applies.` });
  }
}

function fresh(c: EngineCtx, p: PricePoint | undefined): PricePoint | null {
  if (!p || !(p.price > 0)) return null;
  return c.now.getTime() - p.at <= C.maxPriceAgeMinutes * 60_000 ? p : null;
}

async function sendExit(c: EngineCtx, t: TradeRow, reason: string, price: number): Promise<void> {
  // A stop order at Alpaca holds the shares. Cancel it first and wait until Alpaca confirms, so the same
  // shares are never sold twice (selling shares you no longer hold would open a short).
  if (t.stop_order_id) {
    await c.broker.cancelOrder(t.stop_order_id).catch(() => {});
    const o = await c.broker.order(t.stop_order_id).catch(() => null);
    if (o && o.status === "filled") return closeFromStop(c, t, o);
    if (o && !GONE.includes(o.status)) return; // still cancelling: the exit check tries again next minute
    await c.db.prepare("UPDATE trades SET stop_order_id = NULL WHERE id = ?").bind(t.id).run();
  }
  const sentAt = c.now.toISOString();
  // Mark first, send second: if the Worker dies in between, syncOrders finds the order by its ID.
  await c.db.prepare("UPDATE trades SET status = 'pending_exit', exit_reason = ?, order_sent_at = ?, exit_order_id = NULL WHERE id = ?").bind(reason, sentAt, t.id).run();
  const row = { ...t, order_sent_at: sentAt };
  try {
    const order = await c.broker.placeOrder({
      symbol: t.symbol,
      qty: t.qty,
      // A long is closed by selling, a short by buying back. Either way the limit gives a little room to fill.
      side: t.side === "short" ? "buy" : "sell",
      limitPrice: t.side === "short" ? Math.ceil(price * (1 + C.slipPct) * 100) / 100 : Math.floor(price * (1 - C.slipPct) * 100) / 100,
      clientOrderId: exitOrderId(c, row),
    });
    await c.db.prepare("UPDATE trades SET exit_order_id = ? WHERE id = ?").bind(order.id, t.id).run();
  } catch (err) {
    // Left as pending on purpose: the request may have reached Alpaca. syncOrders looks it up by ID next minute.
    await c.notify("order_failed", `The ${t.side === "short" ? "buy-to-cover" : "sell"} order for ${t.symbol} (${reason}) may not have gone through: ${(err as Error).message}. Checking again next minute.`, "error");
  }
}

// ---- 3. The daily scan: a few symbols per tick ----------------------------------------------

export async function loadBars(c: Pick<EngineCtx, "broker" | "now">, symbols: string[], days = 420): Promise<Record<string, Bar[]>> {
  const start = new Date(c.now.getTime() - days * 86_400_000).toISOString().slice(0, 10);
  const end = new Date(c.now.getTime() - 16 * 60_000).toISOString();
  const today = eastern(c.now.getTime()).date;
  let bars: Record<string, Bar[]>;
  try {
    bars = await c.broker.dailyBars(symbols, start, end, "sip");
  } catch (err) {
    const status = (err as { status?: number }).status;
    if (status !== 403 && status !== 422) throw err;
    bars = await c.broker.dailyBars(symbols, start, end, "iex");
  }
  // Signals come from finished days only. Today's half-built bar is dropped.
  return Object.fromEntries(Object.entries(bars).map(([s, b]) => [s, b.filter((x) => x.t < today)]));
}

/** Trading days between the newest finished bar and today, minus one. 0 = the bar is yesterday's. */
const barAge = (lastBar: string, today: string) => tradingDaysHeld(new Date(`${lastBar}T00:00:00Z`), new Date(`${today}T00:00:00Z`)) - 1;

async function scanStep(c: EngineCtx): Promise<void> {
  const today = eastern(c.now.getTime()).date;
  const scan = c.settings.scan as ScanState | undefined;

  if (!scan || scan.date !== today) {
    // First step of the day: is the broad market in an uptrend?
    const spy = (await loadBars(c, [C.marketSymbol]))[C.marketSymbol] ?? [];
    const i = spy.length - 1;
    const trend = i >= 0 ? sma(spy, i, RULE_PARAMS.trendDays) : null;
    const usable = trend !== null && barAge(spy[i].t, today) <= 1;
    const marketUp = usable && spy[i].c > (trend as number);
    const marketDown = usable && spy[i].c < (trend as number);
    await setStatus(c.db, "scan", { date: today, next: 0, marketUp, marketDown } satisfies ScanState);
    await logEvent(c.db, usable ? "info" : "warn", "scan_started", usable ? { marketUp, lastBar: spy[i].t } : { problem: "market data missing or stale; no entries today" });
    return;
  }
  const list = scanList(today);
  if (scan.next >= list.length) return;

  const sleeves = (c.settings.sleeves ?? {}) as Record<string, boolean>;
  const etfs = new Set(C.symbols);
  const stockDipsOn = sleeves[STOCK_RULES.longSleeve] === true;
  // The short rule is only looked for when it could trade: its own switch and the Shorting switch.
  const stockShortsOn = sleeves[STOCK_RULES.shortSleeve] === true && c.settings.shorts_on === true;
  const candlesOn = sleeves[CANDLE_RULES.sleeve] === true;
  const { betCents } = sizeLimits(c);

  const batch = list.slice(scan.next, scan.next + C.batch);
  const bars = await loadBars(c, [...batch]);
  // Shadow bets count as held too, so they get the same bounce exit and are not bought twice.
  const { results: active } = await c.db
    .prepare(`SELECT * FROM trades WHERE mode = ? AND status IN ${ACTIVE}`)
    .bind(c.mode)
    .all<TradeRow>();
  const bySymbol = new Map(active.map((t) => [t.symbol, t]));

  const exits: TradeRow[] = [];
  const entries: { symbol: string; side: "long" | "short"; sleeve: string; label: string; rule: string; age: number; close: number; trend: number }[] = [];
  for (const symbol of batch) {
    const b = bars[symbol] ?? [];
    const i = b.length - 1;
    if (i < 0) continue;
    const held = bySymbol.get(symbol);
    if (held) {
      // The 5-day-average exit belongs to the mechanical rules only. A news bet in the same stock is left alone.
      // Long: yesterday closed back above the average. Short: back below it. On or after the entry day.
      const avg = sma(b, i, C.bounceDays);
      const enteredBy = held.opened_at ? eastern(Date.parse(held.opened_at)).date <= b[i].t : false;
      const crossed = avg !== null && (held.side === "short" ? b[i].c < avg : b[i].c > avg);
      if (MECHANICAL_SLEEVES.includes(held.sleeve) && held.status === "open" && enteredBy && crossed) exits.push(held);
      continue;
    }
    const trend = sma(b, i, RULE_PARAMS.trendDays);
    if (trend === null) continue;
    const base = { symbol, age: barAge(b[i].t, today), close: b[i].c, trend };
    if (etfs.has(symbol)) {
      if (scan.marketUp && pullbackSignal(b, i) === "long") entries.push({ ...base, side: "long", sleeve: C.sleeve, label: "Dip rule: ETF in an uptrend, down 3 days in a row", rule: "C" });
    } else if (stockDipsOn && scan.marketUp && pullbackSignal(b, i) === "long") {
      entries.push({ ...base, side: "long", sleeve: STOCK_RULES.longSleeve, label: "Dip rule: stock in an uptrend, down 3 days in a row", rule: "C_stocks" });
    } else if (stockShortsOn && scan.marketDown === true && fadeSignal(b, i) === "short") {
      entries.push({ ...base, side: "short", sleeve: STOCK_RULES.shortSleeve, label: "Rally rule: stock in a downtrend, up 3 days in a row", rule: "C_short" });
    }
    // The candle rule looks last, so a stock another rule already wants is never bought twice.
    // Same test as the backtest's H3: either pattern after a pullback, stock and market in uptrends.
    if (candlesOn && scan.marketUp && b[i].c > trend && !entries.some((e) => e.symbol === symbol)) {
      const kind = candleKind(b, i);
      if (kind) entries.push({ ...base, side: "long", sleeve: CANDLE_RULES.sleeve, label: kind === "hammer" ? "Candle rule: a hammer after a pullback, in an uptrend" : "Candle rule: bullish engulfing after a pullback, in an uptrend", rule: kind === "hammer" ? "candle_hammer" : "candle_engulfing" });
    }
  }

  if (exits.length + entries.length > 0) {
    const prices = await c.broker.latestPrices([...exits.map((t) => t.symbol), ...entries.map((e) => e.symbol)]);
    for (const t of exits) {
      const p = fresh(c, prices[t.symbol]);
      if (p) await exitTrade(c, t, "bounce", p.price);
      else await logEvent(c.db, "warn", "stale_price", { symbol: t.symbol, tradeId: t.id });
    }
    for (const e of entries) {
      const p = fresh(c, prices[e.symbol]);
      if (!p) {
        await logEvent(c.db, "warn", "entry_skipped", { symbol: e.symbol, reason: "no fresh price" });
        continue;
      }
      // Shorts are whole shares. A stock too expensive for the bet size is passed over quietly: it would
      // be refused anyway, and on a down day there can be many.
      if (e.side === "short" && p.price * 100 > betCents * SHORT_MAX_OVERSIZE) continue;
      await enter(
        c,
        {
          symbol: e.symbol, side: e.side, sleeve: e.sleeve, dataAgeDays: e.age, stopPct: C.stopPct, maxHoldDays: C.maxHoldDays,
          label: e.label,
          signal: { rule: e.rule, close: e.close, avg200: Math.round(e.trend * 100) / 100 },
        },
        p.price,
      );
    }
  }

  // Advance last. If anything above threw, this batch runs again next minute, and repeats are harmless.
  await setStatus(c.db, "scan", { ...scan, next: scan.next + C.batch } satisfies ScanState);
}

/** Sizes a position, runs every guardrail, and only then sends the order. Used by every kind of bet. */
export async function enter(c: EngineCtx, e: EntryPlan, price: number): Promise<EntryResult> {
  const limitsNow = sizeLimits(c);
  const betCents = Math.round(limitsNow.betCents * Math.min(1, Math.max(0.25, e.betScale ?? 1)));
  const priceCents = price * 100;
  const short = e.side === "short";
  // Longs can be a fraction of a share. Shorts must be whole shares, so the size is the nearest whole number.
  const qty = short ? Math.max(1, Math.round(betCents / priceCents)) : Math.floor((betCents / priceCents) * 1000) / 1000;
  const notional = Math.round(qty * priceCents);

  // Real money only goes behind rule sets that passed a backtest. Everything else becomes a shadow bet.
  if (c.mode === "live" && !TESTED_SLEEVES.includes(e.sleeve)) return enterShadow(c, e, price, qty, notional);

  // A short needs three more things checked first: the switch, the account, and that the shares can be borrowed.
  let accountEquityCents = 0;
  if (short) {
    const no: string[] = [];
    if (c.settings.shorts_on !== true) no.push("shorting is switched off");
    else if (notional > betCents * SHORT_MAX_OVERSIZE) no.push(`shorts need whole shares, and one share of ${e.symbol} is more than ${SHORT_MAX_OVERSIZE} times the bet size`);
    else {
      try {
        if (!c.broker.account || !c.broker.asset) throw new Error("no way to ask the broker");
        const [account, asset] = await Promise.all([c.broker.account(), c.broker.asset(e.symbol)]);
        accountEquityCents = Math.round(Number(account.equity) * 100) || 0;
        if (account.shorting_enabled === false) no.push("the broker account does not allow shorting");
        if (!(asset.tradable !== false && asset.shortable === true && asset.easy_to_borrow === true)) no.push(`${e.symbol} cannot be borrowed to short right now`);
      } catch (err) {
        no.push(`could not confirm ${e.symbol} can be shorted (${(err as Error).message})`);
      }
    }
    if (no.length) {
      await logEvent(c.db, "info", "entry_refused", { symbol: e.symbol, reasons: no });
      return { placed: false, reasons: no };
    }
  }
  const risk = await riskChecks(c, e, false);
  if (risk.length) {
    await logEvent(c.db, "info", "entry_refused", { symbol: e.symbol, reasons: risk });
    return { placed: false, reasons: risk };
  }

  const now = c.now.getTime();
  const counts = await c.db
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM trades WHERE mode = ?1 AND shadow = 0 AND status IN ${ACTIVE}) AS open_count,
         (SELECT COALESCE(SUM(notional_cents), 0) FROM trades WHERE mode = ?1 AND shadow = 0 AND status IN ${ACTIVE}) AS open_notional,
         (SELECT COUNT(*) FROM trades WHERE mode = ?1 AND shadow = 0 AND status != 'cancelled' AND created_at >= ?2 AND sleeve = ?4) AS new_today,
         (SELECT COALESCE(SUM(pnl_cents), 0) FROM trades WHERE mode = ?1 AND shadow = 0 AND status = 'closed' AND closed_at >= ?3) AS week_pnl`,
    )
    .bind(c.mode, easternDayStart(now).toISOString(), easternWeekStart(now).toISOString(), e.sleeve)
    .first<{ open_count: number; open_notional: number; new_today: number; week_pnl: number }>();

  const state: GuardState = {
    enabled: c.enabled,
    paused: c.settings.paused === true,
    killSwitchTripped: c.settings.kill_switch_tripped === true,
    marketOpen: true,
    minutesSinceOpen: eastern(now).sinceOpen,
    bookEquityCents: c.bookEquityCents,
    accountEquityCents, // only matters for shorts
    weekPnlCents: counts?.week_pnl ?? 0,
    openCount: counts?.open_count ?? 0,
    openNotionalCents: counts?.open_notional ?? 0,
    newTradesToday: counts?.new_today ?? 0,
  };
  const limits: GuardLimits = {
    maxOpen: limitsNow.maxOpen,
    // Each kind of bet has its own daily allowance, so rule C can never use up Claude's, or the other way round.
    maxNewPerDay: e.sleeve === "news_bet" ? Number(c.settings.news_bets_per_day ?? 1) : Number(c.settings.max_new_trades_per_day ?? 3),
    weeklyLossLimitCents: Number(c.settings.weekly_loss_limit_cents ?? 6000),
    shortFloorEquityCents: Number(c.settings.short_floor_equity_cents ?? 210_000),
    openDelayMinutes: Number(c.settings.open_delay_minutes ?? 15),
    allowedSymbols: Array.isArray(c.settings.allowed_symbols) ? (c.settings.allowed_symbols as string[]) : [],
    sleeves: (c.settings.sleeves ?? {}) as Record<string, boolean>,
    // A whole-share short cannot hit the bet size exactly, so it gets the same room the size check above allows.
    maxPositionCents: short ? Math.round(betCents * SHORT_MAX_OVERSIZE) : betCents,
    shortsOn: c.settings.shorts_on === true,
  };

  const verdict = checkEntry(state, limits, { symbol: e.symbol, side: short ? "short" : "long", sleeve: e.sleeve, notionalCents: notional, dataAgeDays: e.dataAgeDays });
  if (!verdict.allowed) {
    await logEvent(c.db, "info", "entry_refused", { symbol: e.symbol, reasons: verdict.reasons });
    return { placed: false, reasons: verdict.reasons };
  }

  const sentAt = c.now.toISOString();
  const signal = JSON.stringify({ ...e.signal, price });
  const row = await c.db
    .prepare(
      "INSERT INTO trades (mode, shadow, sleeve, symbol, side, qty, stop_cents, signal, status, order_sent_at, created_at, notional_cents, stop_pct, max_hold_days, label, target_pct) " +
        "VALUES (?, 0, ?, ?, ?, ?, ?, ?, 'pending_entry', ?, ?, ?, ?, ?, ?, ?) RETURNING id",
    )
    .bind(c.mode, e.sleeve, e.symbol, short ? "short" : "long", qty, Math.round(priceCents * (short ? 1 + e.stopPct : 1 - e.stopPct)), signal, sentAt, sentAt, notional, e.stopPct, e.maxHoldDays, e.label, e.targetPct ?? null)
    .first<{ id: number }>();
  if (!row) throw new Error("could not record the trade");

  try {
    const order = await c.broker.placeOrder({
      symbol: e.symbol,
      qty,
      // Opening a short is a sell: willing to take a little less. Opening a long is a buy: willing to pay a little more.
      side: short ? "sell" : "buy",
      limitPrice: short ? Math.floor(price * (1 - C.slipPct) * 100) / 100 : Math.ceil(price * (1 + C.slipPct) * 100) / 100,
      clientOrderId: entryOrderId(c, row.id),
    });
    await c.db.prepare("UPDATE trades SET broker_order_id = ? WHERE id = ?").bind(order.id, row.id).run();
  } catch (err) {
    // Left as pending on purpose: the request may have reached Alpaca. syncOrders looks it up by ID next minute.
    await c.notify("order_failed", `The ${short ? "short" : "buy"} order for ${e.symbol} may not have gone through: ${(err as Error).message}. Checking again next minute.`, "error");
  }
  return { placed: true, tradeId: row.id };
}

/**
 * A shadow bet: what an untested rule set would have done with real money switched on. Recorded at the
 * price right now, never sent to the broker, closed by the same exit rules at market prices. Its own
 * light checks: the rule set's switch, no second shadow bet in the same stock, and its daily allowance.
 */
async function enterShadow(c: EngineCtx, e: EntryPlan, price: number, qty: number, notional: number): Promise<EntryResult> {
  const short = e.side === "short";
  const no: string[] = [];
  if (((c.settings.sleeves ?? {}) as Record<string, boolean>)[e.sleeve] !== true) no.push(`sleeve ${e.sleeve} is switched off`);
  if (short && c.settings.shorts_on !== true) no.push("shorting is switched off");
  const now = c.now.getTime();
  const counts = await c.db
    .prepare(
      `SELECT (SELECT COUNT(*) FROM trades WHERE mode = ?1 AND shadow = 1 AND status = 'open' AND symbol = ?2) AS held,
              (SELECT COUNT(*) FROM trades WHERE mode = ?1 AND shadow = 1 AND sleeve = ?3 AND created_at >= ?4) AS today`,
    )
    .bind(c.mode, e.symbol, e.sleeve, easternDayStart(now).toISOString())
    .first<{ held: number; today: number }>();
  if ((counts?.held ?? 0) > 0) no.push(`already holding a shadow bet in ${e.symbol}`);
  const allowance = e.sleeve === "news_bet" ? Number(c.settings.news_bets_per_day ?? 1) : Number(c.settings.max_new_trades_per_day ?? 3);
  if ((counts?.today ?? 0) >= allowance) no.push(`${e.sleeve} already made ${allowance} shadow bets today`);
  no.push(...(await riskChecks(c, e, true)));
  if (no.length) {
    await logEvent(c.db, "info", "entry_refused", { symbol: e.symbol, shadow: true, reasons: no });
    return { placed: false, reasons: no };
  }
  const nowIso = c.now.toISOString();
  const entryCents = Math.round(price * 100);
  const stopCents = Math.round(entryCents * (short ? 1 + e.stopPct : 1 - e.stopPct));
  const targetCents = e.targetPct ? Math.round(entryCents * (short ? 1 - e.targetPct : 1 + e.targetPct)) : null;
  const row = await c.db
    .prepare(
      "INSERT INTO trades (mode, shadow, sleeve, symbol, side, qty, entry_cents, stop_cents, target_cents, signal, status, order_sent_at, created_at, opened_at, notional_cents, stop_pct, max_hold_days, label, target_pct) " +
        "VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id",
    )
    .bind(c.mode, e.sleeve, e.symbol, short ? "short" : "long", qty, entryCents, stopCents, targetCents, JSON.stringify({ ...e.signal, price }), nowIso, nowIso, nowIso, notional, e.stopPct, e.maxHoldDays, e.label, e.targetPct ?? null)
    .first<{ id: number }>();
  if (!row) throw new Error("could not record the shadow bet");
  await c.notify("shadow_opened", `SHADOW ${short ? "short" : "buy"} (no order, untested rule): ${e.symbol} at ${money(entryCents)}. ${e.label}.`);
  return { placed: true, tradeId: row.id };
}

/** Closes a shadow bet at a market price. No order: it is bookkeeping only. */
async function closeShadow(c: EngineCtx, t: TradeRow, reason: string, price: number): Promise<void> {
  if (t.entry_cents === null) return;
  const dir = t.side === "short" ? -1 : 1;
  const exitCents = Math.round(price * 100);
  const pnl = Math.round((exitCents - t.entry_cents) * t.qty * dir);
  await c.db.prepare("UPDATE trades SET status = 'closed', exit_cents = ?, exit_reason = ?, pnl_cents = ?, closed_at = ? WHERE id = ?").bind(exitCents, reason, pnl, c.now.toISOString(), t.id).run();
  await c.notify("shadow_closed", `SHADOW closed ${t.symbol} at ${money(exitCents)}: ${signed(pnl)}. Reason: ${reason}. No money moved.`);
}

/** Every exit goes through here: a shadow bet is closed on paper, a real one by an order. */
async function exitTrade(c: EngineCtx, t: TradeRow, reason: string, price: number): Promise<void> {
  if (t.shadow === 1) return closeShadow(c, t, reason, price);
  return sendExit(c, t, reason, price);
}

/** Records a trade closed by its stop order at Alpaca. */
async function closeFromStop(c: EngineCtx, t: TradeRow, order: AlpacaOrder): Promise<void> {
  const price = Number(order.filled_avg_price) || 0;
  const filled = Number(order.filled_qty) || 0;
  if (!(price > 0) || !(filled > 0) || t.entry_cents === null) return;
  const dir = t.side === "short" ? -1 : 1;
  const exitCents = Math.round(price * 100);
  const pnl = (t.pnl_cents ?? 0) + Math.round((exitCents - t.entry_cents) * filled * dir);
  await c.db
    .prepare("UPDATE trades SET status = 'closed', exit_cents = ?, exit_reason = 'stop', pnl_cents = ?, exit_order_id = ?, closed_at = ? WHERE id = ?")
    .bind(exitCents, pnl, order.id, c.now.toISOString(), t.id)
    .run();
  const pct = ((exitCents / t.entry_cents - 1) * 100 * dir).toFixed(1);
  await c.notify("trade_closed", `${dir < 0 ? "COVERED" : "SOLD"} ${t.symbol} at ${money(exitCents)}: ${signed(pnl)} (${pct}%). Reason: stop (Alpaca's stop order). ${c.mode.toUpperCase()}.`);
}

const GONE = ["canceled", "expired", "rejected", "replaced", "done_for_day"];

/**
 * Risk filters every bet passes, real or shadow (Dec 16, 2026):
 * - At most `max_per_sector` open bets in one group of stocks that move together.
 * - No short in a crowded short (5+ days to cover, from FINRA) or in a stock Reddit is piling into.
 * Missing data never blocks a bet: it only blocks when it knows.
 */
async function riskChecks(c: EngineCtx, e: EntryPlan, shadow: boolean): Promise<string[]> {
  const no: string[] = [];
  const cap = Number(c.settings.max_per_sector ?? 3);
  const group = sameGroup(e.symbol);
  const held = await c.db
    .prepare(`SELECT COUNT(*) AS n FROM trades WHERE mode = ? AND shadow = ? AND status IN ${ACTIVE} AND symbol IN (${group.map(() => "?").join(", ")})`)
    .bind(c.mode, shadow ? 1 : 0, ...group)
    .first<{ n: number }>();
  if ((held?.n ?? 0) >= cap) no.push(`already ${held?.n} open in ${groupOf(e.symbol)} (the cap is ${cap})`);
  if (e.side === "short") {
    const si = await loadShortInterest(c.db, e.symbol).catch(() => null);
    if (si && si.days_to_cover >= CROWDED_DAYS_TO_COVER) no.push(`${e.symbol} is a crowded short: ${si.days_to_cover.toFixed(1)} days to cover (FINRA, ${si.settlement_date})`);
    const crowd = crowdRisk(c.settings.social as SocialSnapshot | undefined, e.symbol);
    if (crowd) no.push(`${crowd}: too hot to short`);
  }
  return no;
}

export { fresh as freshPrice };
