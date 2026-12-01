// Claude's daily call: the context engine's main loop.
//
// Once a day, shortly after the open:
//   1. grade   - score earlier calls against what prices actually did
//   2. pick    - choose up to five stocks that are in the news or moving
//   3. context - for each, one per minute: price history, recent headlines, calendar
//   4. ask     - one request to Claude; record every view; buy the pick (paper) if it passes the guardrails
//
// Progress is saved after each step, so the work spreads over a few one-minute ticks
// and a crash never repeats a step that already finished.

import type { AlpacaNewsItem } from "./alpaca";
import { calendarFor } from "./calendar";
import { askClaude, costCents, type ClaudeResult, type Packet } from "./claude";
import { logEvent, setStatus } from "./db";
import { enter, freshPrice, loadBars, type Broker, type EngineCtx } from "./engine";
import { buildHistory, forwardReturn } from "./history";
import { WATCHED } from "./rules";
import { eastern } from "./time";

export const NEWS_BET = {
  sleeve: "news_bet",
  stopPct: 0.05,
  maxCandidates: 8,
  /** A stock with no headline still makes the list if it has moved this much today. */
  minMovePct: 0.02,
  /** Headlines newer than this count as today's news. */
  headlineHours: 20,
  historyDays: 760, // about two years of daily prices
  maxAttempts: 3,
} as const;

export interface CallCtx extends EngineCtx {
  broker: Broker & { news(symbols: string[], limit?: number, opts?: { start?: string; sort?: "asc" | "desc" }): Promise<AlpacaNewsItem[]> };
  anthropicKey?: string;
  /** Tests pass a fake. */
  ask?: (apiKey: string, model: string, date: string, packets: Packet[], maxPicks: number) => Promise<ClaudeResult>;
}

interface Candidate {
  symbol: string;
  price: number;
  why: string;
}

interface CallState {
  date: string;
  step: "context" | "ask" | "done";
  candidates: Candidate[];
  packets: Packet[];
  next: number;
  attempts: number;
}

const pct = (x: number) => `${x >= 0 ? "+" : ""}${(x * 100).toFixed(1)}%`;
const addDays = (date: string, n: number) => new Date(Date.parse(`${date}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

export async function runDailyCall(c: CallCtx): Promise<void> {
  const today = eastern(c.now.getTime()).date;

  if (c.settings.graded !== today) {
    await gradeCalls(c, today);
    await setStatus(c.db, "graded", today);
    return;
  }

  const state = c.settings.call as CallState | undefined;
  if (state?.date === today && state.step === "done") return;
  if (!state || state.date !== today) return pick(c, today);
  if (state.step === "context") return context(c, state, today);
  return ask(c, state, today);
}

const save = (c: CallCtx, state: CallState) => setStatus(c.db, "call", state);

async function finish(c: CallCtx, today: string, note: string): Promise<void> {
  await c.db.prepare("INSERT OR IGNORE INTO call_days (for_date, note, created_at) VALUES (?, ?, ?)").bind(today, note, c.now.toISOString()).run();
  await logEvent(c.db, "info", "call_skipped", { text: note });
  await save(c, { date: today, step: "done", candidates: [], packets: [], next: 0, attempts: 0 });
}

// ---- pick ----------------------------------------------------------------------------------

async function pick(c: CallCtx, today: string): Promise<void> {
  if ((c.settings.sleeves as Record<string, boolean> | undefined)?.news_bet !== true) return finish(c, today, "News bets are switched off.");
  if (!c.anthropicKey) return finish(c, today, "No Claude API key yet, so there is no daily call.");

  const spent = await c.db.prepare("SELECT COALESCE(SUM(cost_cents), 0) AS cents FROM call_days WHERE for_date >= ?").bind(`${today.slice(0, 7)}-01`).first<{ cents: number }>();
  const budget = Number(c.settings.claude_budget_cents ?? 500);
  if ((spent?.cents ?? 0) >= budget) return finish(c, today, `This month's Claude budget ($${(budget / 100).toFixed(2)}) is used up.`);

  // Stocks with a watchlist headline since yesterday afternoon.
  const since = new Date(c.now.getTime() - NEWS_BET.headlineHours * 3_600_000).toISOString();
  const { results: heads } = await c.db
    .prepare("SELECT symbols, tier, group_id, phrase FROM headlines WHERE published_at >= ? ORDER BY id DESC LIMIT 60")
    .bind(since)
    .all<{ symbols: string | null; tier: string; group_id: string; phrase: string }>();
  const watch = new Set<string>(WATCHED);
  const news = new Map<string, { score: number; why: string }>();
  for (const h of heads) {
    let symbols: string[] = [];
    try {
      symbols = JSON.parse(h.symbols ?? "[]");
    } catch {
      continue;
    }
    for (const s of symbols) {
      if (!watch.has(s) || news.has(s)) continue;
      news.set(s, { score: h.tier === "alert" ? 3 : 2, why: `watchlist headline (${h.group_id}: "${h.phrase}")` });
    }
  }

  const prices = await pricesFor(c, WATCHED);
  const ranked: (Candidate & { score: number })[] = [];
  for (const symbol of WATCHED) {
    const p = freshPrice(c, prices[symbol]);
    if (!p || !p.prevClose) continue;
    const move = p.price / p.prevClose - 1;
    const n = news.get(symbol);
    const moving = Math.abs(move) >= NEWS_BET.minMovePct;
    if (!n && !moving) continue;
    const why = [n?.why, `${pct(move)} today`].filter(Boolean).join("; ");
    ranked.push({ symbol, price: p.price, why, score: (n?.score ?? 0) + Math.min(3, Math.abs(move) / NEWS_BET.minMovePct) });
  }
  ranked.sort((a, b) => b.score - a.score);
  const candidates = ranked.slice(0, NEWS_BET.maxCandidates).map(({ symbol, price, why }) => ({ symbol, price, why }));
  if (candidates.length === 0) return finish(c, today, "Nothing on the watchlist is in the news or moving 2% or more.");

  await save(c, { date: today, step: "context", candidates, packets: [], next: 0, attempts: 0 });
}

/**
 * One request for the whole list. If that is refused (one delisted ticker can sink the request),
 * ask again in small groups and carry on with the groups that work.
 */
async function pricesFor(c: CallCtx, symbols: readonly string[]): Promise<Awaited<ReturnType<Broker["latestPrices"]>>> {
  try {
    return await c.broker.latestPrices([...symbols]);
  } catch {
    const out: Awaited<ReturnType<Broker["latestPrices"]>> = {};
    const failed: string[] = [];
    for (let i = 0; i < symbols.length; i += 25) {
      const group = symbols.slice(i, i + 25);
      try {
        Object.assign(out, await c.broker.latestPrices([...group]));
      } catch {
        failed.push(...group);
      }
    }
    if (failed.length) await logEvent(c.db, "warn", "prices_partial", { text: `No prices for a group of tickers, likely one bad symbol among: ${failed.join(", ")}` });
    return out;
  }
}

// ---- context -------------------------------------------------------------------------------

async function context(c: CallCtx, state: CallState, today: string): Promise<void> {
  const cand = state.candidates[state.next];
  const bars = (await loadBars(c, [cand.symbol], NEWS_BET.historyDays))[cand.symbol] ?? [];
  const history = buildHistory(bars, cand.price);
  if (history) {
    const items = await c.broker.news([cand.symbol], 6, { start: new Date(c.now.getTime() - 36 * 3_600_000).toISOString(), sort: "desc" });
    const calendar = await calendarFor(c.db, cand.symbol, today, addDays(today, 7));
    const src = (c.settings.calendar_sources ?? {}) as { date?: string; earnings?: boolean; economic?: boolean };
    const haveEarnings = src.date === today && src.earnings === true;
    const haveEconomic = src.date === today && src.economic === true;
    if (!haveEarnings) calendar.push("Earnings dates unknown: do not assume none are near.");
    if (!haveEconomic) calendar.push("Economic release dates unknown.");
    if (calendar.length === 0) calendar.push("Nothing scheduled in the next 7 days.");
    state.packets.push({
      symbol: cand.symbol,
      price: cand.price,
      why: cand.why,
      headlines: items.map((i) => i.headline).slice(0, 6),
      history,
      calendar,
    });
  }
  state.next++;
  if (state.next >= state.candidates.length) state.step = "ask";
  await save(c, state);
}

// ---- ask -----------------------------------------------------------------------------------

async function ask(c: CallCtx, state: CallState, today: string): Promise<void> {
  if (state.packets.length === 0) return finish(c, today, "Not enough price history on today's candidates.");
  const model = String(c.settings.claude_model ?? "claude-opus-5-5");
  const maxPicks = Math.max(1, Number(c.settings.news_bets_per_day ?? 1));

  let result: ClaudeResult;
  try {
    result = await (c.ask ?? askClaude)(c.anthropicKey as string, model, today, state.packets, maxPicks);
  } catch (err) {
    state.attempts++;
    if (state.attempts >= NEWS_BET.maxAttempts) {
      await finish(c, today, `Claude did not answer after ${NEWS_BET.maxAttempts} tries: ${(err as Error).message}.`);
      await c.notify("call_failed", `No daily call today: Claude did not answer after ${NEWS_BET.maxAttempts} tries (${(err as Error).message}). Rule C is not affected.`, "warn");
    } else await save(c, state);
    return;
  }

  const { call } = result;
  const cost = costCents(result.inputTokens, result.outputTokens, Number(c.settings.claude_input_cents_per_mtok ?? 500), Number(c.settings.claude_output_cents_per_mtok ?? 2500));
  const nowIso = c.now.toISOString();
  const packetOf = new Map(state.packets.map((p) => [p.symbol, p]));
  const pickOf = new Map(call.picks.map((p) => [p.symbol, p]));

  // Record everything first and mark the day done. Only then place orders, so a crash can never buy twice.
  await c.db.batch([
    ...call.candidates.map((v) => {
      const p = pickOf.get(v.symbol);
      return c.db
        .prepare("INSERT OR IGNORE INTO calls (for_date, symbol, picked, verdict, expected, confidence, reason, hold_days, thesis, wrong_if, context, price_cents, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(today, v.symbol, p ? 1 : 0, v.verdict, v.expected, v.confidence, v.reason, p?.holdDays ?? null, p?.thesis ?? null, p?.wrongIf ?? null, JSON.stringify(packetOf.get(v.symbol) ?? null), Math.round((packetOf.get(v.symbol)?.price ?? 0) * 100), nowIso);
    }),
    c.db
      .prepare("INSERT OR REPLACE INTO call_days (for_date, market_read, picks, model, input_tokens, output_tokens, cost_cents, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(today, call.marketRead, call.picks.length ? call.picks.map((p) => p.symbol).join(",") : null, result.model, result.inputTokens, result.outputTokens, cost, nowIso),
  ]);
  await save(c, { ...state, step: "done", packets: [] });

  const views = call.candidates.map((v) => `${v.symbol} ${v.expected} (${v.confidence}/5)`).join(", ");
  if (call.picks.length === 0) {
    await c.notify("daily_call", `TODAY'S CALL: no bet.\n${call.marketRead}\nViews: ${views}`);
    return;
  }

  const prices = await c.broker.latestPrices(call.picks.map((p) => p.symbol));
  const lines: string[] = [];
  const bought: string[] = [];
  for (const p of call.picks) {
    let outcome: string;
    const held = await c.db.prepare("SELECT 1 FROM trades WHERE mode = ? AND shadow = 0 AND symbol = ? AND status IN ('pending_entry', 'open', 'pending_exit') LIMIT 1").bind(c.mode, p.symbol).first();
    const price = freshPrice(c, prices[p.symbol]);
    if (held) outcome = "Not bought: already holding it.";
    else if (!price) outcome = "Not bought: no fresh price.";
    else {
      const res = await enter(
        c,
        {
          symbol: p.symbol, sleeve: NEWS_BET.sleeve, dataAgeDays: 0, stopPct: NEWS_BET.stopPct, maxHoldDays: p.holdDays,
          label: `News bet, ${p.holdDays}-day hold: ${p.thesis}`.slice(0, 300),
          signal: { rule: "news_bet", thesis: p.thesis, wrongIf: p.wrongIf, holdDays: p.holdDays },
        },
        price.price,
      );
      if (res.placed) bought.push(p.symbol);
      outcome = res.placed ? "Buy order sent (paper)." : `Not bought: ${(res.reasons ?? []).join(", ")}.`;
    }
    lines.push(`BUY ${p.symbol}, hold ${p.holdDays} day${p.holdDays === 1 ? "" : "s"}. ${p.thesis}\nWrong if: ${p.wrongIf}\n${outcome}`);
  }
  if (bought.length) await c.db.prepare("UPDATE call_days SET bought = ? WHERE for_date = ?").bind(bought.join(","), today).run();
  await c.notify("daily_call", `TODAY'S CALL\n${call.marketRead}\n\n${lines.join("\n\n")}\n\nViews: ${views}`);
}

// ---- grade ---------------------------------------------------------------------------------

/** Fills in what each earlier call's stock actually did. Runs once a day, a few symbols at a time. */
export async function gradeCalls(c: Pick<CallCtx, "db" | "broker" | "now">, today: string): Promise<number> {
  const { results } = await c.db
    .prepare("SELECT id, for_date, symbol, price_cents FROM calls WHERE graded_at IS NULL AND for_date < ? ORDER BY for_date LIMIT 40")
    .bind(today)
    .all<{ id: number; for_date: string; symbol: string; price_cents: number }>();
  if (results.length === 0) return 0;

  const symbols = [...new Set(results.map((r) => r.symbol))].slice(0, 12);
  const bars = await loadBars(c, symbols, 30);
  let graded = 0;
  for (const r of results) {
    const b = bars[r.symbol];
    if (!b) continue;
    const price = r.price_cents / 100;
    const [d0, d1, d3, d5] = [0, 1, 3, 5].map((k) => forwardReturn(b, r.for_date, price, k));
    await c.db
      .prepare("UPDATE calls SET ret_0d = ?, ret_1d = ?, ret_3d = ?, ret_5d = ?, graded_at = ? WHERE id = ?")
      // Graded once the 5-day number exists. A call still incomplete after 20 days is closed out as it stands.
      .bind(d0, d1, d3, d5, d5 !== null || r.for_date < addDays(today, -20) ? c.now.toISOString() : null, r.id)
      .run();
    graded++;
  }
  return graded;
}
