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

import type { AlpacaNewsItem, Bar } from "./alpaca";
import { calendarFor } from "./calendar";
import { askClaude, costCents, type ClaudeResult, type DailyCall, type Packet } from "./claude";
import { logEvent, setStatus } from "./db";
import { backdropLines, loadDrivers } from "./drivers";
import { fetchCompanyNews, fetchEarningsSurprises, fetchFilings, fetchInsiderLine } from "./finnhub";
import { buzzLine, type SocialSnapshot } from "./social";
import { enter, freshPrice, loadBars, type Broker, type EngineCtx } from "./engine";
import { buildHistory, forwardReturn } from "./history";
import { MECHANICAL_SLEEVES, WATCHED } from "./rules";
import { atrPct, buildTechnicals } from "./technicals";
import { eastern } from "./time";

export const NEWS_BET = {
  sleeve: "news_bet",
  /** The most a news bet may lose at its stop, as a fraction of a full bet: $5 on a $100 bet. */
  stopPct: 0.05,
  /**
   * Volatility-aware stops (Dec 16, 2026). Two of the first four news bets (AMD, AVGO) were stopped out
   * by ordinary daily swings, one on its first day. The stop now sits at least 1.5 times the stock's
   * typical daily range away, up to 8%, and the bet shrinks so the dollars lost at the stop stay at most
   * $5. Wide-swinging stocks get room to move; the risk per bet does not grow.
   */
  atrStopMultiple: 1.5,
  maxStopPct: 0.08,
  maxCandidates: 8,
  /** A stock with no headline still makes the list if it has moved this much today. */
  minMovePct: 0.02,
  /** Headlines newer than this count as today's news. */
  headlineHours: 20,
  historyDays: 760, // about two years of daily prices
  maxAttempts: 3,
  /** A pick waiting for approval expires after this long. */
  approvalMinutes: 90,
  /** The broad market, for "is this stock moving on its own?". */
  market: [
    ["SPY", "S&P 500"],
    ["QQQ", "Nasdaq 100"],
    ["IWM", "Small caps"],
  ],
  filingDays: 14,
} as const;

export interface CallCtx extends EngineCtx {
  broker: Broker & { news(symbols: string[], limit?: number, opts?: { start?: string; sort?: "asc" | "desc" }): Promise<AlpacaNewsItem[]> };
  anthropicKey?: string;
  /** Optional second source for headlines and SEC filings. */
  finnhubKey?: string;
  fetchFn?: typeof fetch;
  /** Tests pass a fake. */
  ask?: (apiKey: string, model: string, date: string, packets: Packet[], maxPicks: number, backdrop?: string[], allowShorts?: boolean) => Promise<ClaudeResult>;
}

export interface Candidate {
  symbol: string;
  price: number;
  why: string;
  /** Today's opening price, when known. */
  open?: number;
  prevClose?: number;
}

/**
 * Splits today's move around the open, for Claude: "Opened +3.1% from yesterday's close
 * (overnight and pre-market trading). +0.9% since the open."
 */
/** Today's opening price from a snapshot. Before the open the snapshot still holds yesterday's bar, so that one doesn't count. */
export function todayOpen(p: { open?: number; openAt?: number }, today: string): number | undefined {
  return p.open && p.openAt && eastern(p.openAt + 12 * 3_600_000).date === today ? p.open : undefined;
}

export function beforeOpenLine(prevClose: number | undefined, open: number | undefined, price: number): string | undefined {
  if (!(prevClose && prevClose > 0) || !(open && open > 0) || !(price > 0)) return undefined;
  const sign = (x: number) => `${x >= 0 ? "+" : ""}${(x * 100).toFixed(1)}%`;
  const gap = open / prevClose - 1, since = price / open - 1, total = price / prevClose - 1;
  const share = Math.abs(total) >= 0.005 && Math.sign(gap) === Math.sign(total) ? ` About ${Math.min(100, Math.round((gap / total) * 100))}% of today's move came before the open.` : "";
  return `Opened ${sign(gap)} from yesterday's close (overnight and pre-market trading). ${sign(since)} since the open.${share}`;
}

export interface CallState {
  date: string;
  step: "context" | "ask" | "done";
  candidates: Candidate[];
  packets: Packet[];
  next: number;
  attempts: number;
  /** How the broad market is doing today, as plain lines. */
  market?: string[];
}

/** Two headlines are the same story if they match once case and punctuation are ignored. */
const norm = (h: string) => h.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().slice(0, 80);
export const pct = (x: number) => `${x >= 0 ? "+" : ""}${(x * 100).toFixed(1)}%`;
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

  const budget = Number(c.settings.claude_budget_cents ?? 500);
  if ((await monthSpendCents(c.db, today)) >= budget) return finish(c, today, `This month's Claude budget ($${(budget / 100).toFixed(2)}) is used up.`);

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
    const open = todayOpen(p, today);
    ranked.push({ symbol, price: p.price, why, open, prevClose: p.prevClose, score: (n?.score ?? 0) + Math.min(3, Math.abs(move) / NEWS_BET.minMovePct) });
  }
  ranked.sort((a, b) => b.score - a.score);
  const candidates = ranked.slice(0, NEWS_BET.maxCandidates).map(({ symbol, price, why, open, prevClose }) => ({ symbol, price, why, open, prevClose }));
  if (candidates.length === 0) return finish(c, today, "Nothing on the watchlist is in the news or moving 2% or more.");

  const market = await marketLines(c);
  await save(c, { date: today, step: "context", candidates, packets: [], next: 0, attempts: 0, market });
}

/** What Claude has cost this month, in cents: morning calls and midday looks together. */
export async function monthSpendCents(db: D1Database, today: string): Promise<number> {
  const from = `${today.slice(0, 7)}-01`;
  const row = await db
    .prepare("SELECT (SELECT COALESCE(SUM(cost_cents), 0) FROM call_days WHERE for_date >= ?1) + (SELECT COALESCE(SUM(cost_cents), 0) FROM looks WHERE for_date >= ?1) AS cents")
    .bind(from)
    .first<{ cents: number }>();
  return row?.cents ?? 0;
}

/** How the broad market is doing today, so a stock's move can be read against it. Best effort: empty on any failure. */
export async function marketLines(c: CallCtx): Promise<string[]> {
  const out: string[] = [];
  try {
    const idx = await c.broker.latestPrices(NEWS_BET.market.map(([s]) => s));
    for (const [symbol, name] of NEWS_BET.market) {
      const p = freshPrice(c, idx[symbol]);
      if (p?.prevClose) out.push(`${name} (${symbol}): ${pct(p.price / p.prevClose - 1)} today`);
    }
  } catch {
    // The call goes ahead without it.
  }
  return out;
}

/**
 * One request for the whole list. If that is refused (one delisted ticker can sink the request),
 * ask again in small groups and carry on with the groups that work.
 */
export async function pricesFor(c: CallCtx, symbols: readonly string[]): Promise<Awaited<ReturnType<Broker["latestPrices"]>>> {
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
  const packet = await buildPacket(c, state.candidates[state.next], today);
  if (packet) state.packets.push(packet);
  state.next++;
  if (state.next >= state.candidates.length) state.step = "ask";
  await save(c, state);
}

/** Everything Claude is shown about one stock. Null when there is not enough price history to say how it behaved before. */
export async function buildPacket(c: CallCtx, cand: Candidate, today: string): Promise<Packet | null> {
  const bars = (await loadBars(c, [cand.symbol], NEWS_BET.historyDays))[cand.symbol] ?? [];
  const history = buildHistory(bars, cand.price);
  if (!history) return null;
  {
    const items = await c.broker.news([cand.symbol], 6, { start: new Date(c.now.getTime() - 36 * 3_600_000).toISOString(), sort: "desc" });
    const calendar = await calendarFor(c.db, cand.symbol, today, addDays(today, 7));
    const src = (c.settings.calendar_sources ?? {}) as { date?: string; earnings?: boolean; economic?: boolean };
    const haveEarnings = src.date === today && src.earnings === true;
    const haveEconomic = src.date === today && src.economic === true;
    if (!haveEarnings) calendar.push("Earnings dates unknown: do not assume none are near.");
    if (!haveEconomic) calendar.push("Economic release dates unknown.");
    if (calendar.length === 0) calendar.push("Nothing scheduled in the next 7 days.");

    // A second news source and the SEC filing list. Either can fail without stopping the call.
    const headlines = items.map((i) => i.headline).slice(0, 6);
    let filings = ["SEC filings unknown: no source connected."];
    let earnings: string[] | undefined;
    let insiders: string | undefined;
    if (c.finnhubKey) {
      try {
        const more = await fetchCompanyNews(c.finnhubKey, cand.symbol, addDays(today, -2), today, c.fetchFn);
        const seen = new Set(headlines.map(norm));
        for (const h of more) {
          if (headlines.length >= 10) break;
          if (!seen.has(norm(h))) (seen.add(norm(h)), headlines.push(h));
        }
      } catch (err) {
        await logEvent(c.db, "warn", "finnhub_news_failed", { text: `${cand.symbol}: ${(err as Error).message}` });
      }
      try {
        filings = await fetchFilings(c.finnhubKey, cand.symbol, addDays(today, -NEWS_BET.filingDays), today, c.fetchFn);
      } catch (err) {
        filings = ["SEC filings unknown: the lookup failed."];
        await logEvent(c.db, "warn", "finnhub_filings_failed", { text: `${cand.symbol}: ${(err as Error).message}` });
      }
      try {
        earnings = await fetchEarningsSurprises(c.finnhubKey, cand.symbol, c.fetchFn);
      } catch {
        earnings = undefined; // optional context: a failed lookup is just left out
      }
      try {
        insiders = await fetchInsiderLine(c.finnhubKey, cand.symbol, addDays(today, -90), c.fetchFn);
      } catch {
        insiders = undefined; // also optional: Finnhub's free plan may not include it
      }
    }

    const beforeOpen = beforeOpenLine(cand.prevClose, cand.open, cand.price);
    const reddit = buzzLine(c.settings.social as SocialSnapshot | undefined, cand.symbol);
    return { symbol: cand.symbol, price: cand.price, why: cand.why, headlines, filings, history, technicals: buildTechnicals(bars, cand.price), calendar, ...(beforeOpen ? { beforeOpen } : {}), ...(earnings ? { earnings } : {}), ...(insiders ? { insiders } : {}), ...(reddit ? { reddit } : {}) };
  }
}

// ---- ask -----------------------------------------------------------------------------------

async function ask(c: CallCtx, state: CallState, today: string): Promise<void> {
  if (state.packets.length === 0) return finish(c, today, "Not enough price history on today's candidates.");
  const maxPicks = Math.max(1, Number(c.settings.news_bets_per_day ?? 1));

  let d: Decision;
  try {
    d = await decide(c, today, state.packets, maxPicks, state.market ?? []);
  } catch (err) {
    state.attempts++;
    if (state.attempts >= NEWS_BET.maxAttempts) {
      await finish(c, today, `Claude did not answer after ${NEWS_BET.maxAttempts} tries: ${(err as Error).message}.`);
      await c.notify("call_failed", `No daily call today: Claude did not answer after ${NEWS_BET.maxAttempts} tries (${(err as Error).message}). The price rules are not affected.`, "warn");
    } else await save(c, state);
    return;
  }

  const { call } = d.result;
  const nowIso = c.now.toISOString();
  // Record everything first and mark the day done. Only then place orders, so a crash can never buy twice.
  await c.db.batch([
    ...viewRows(c.db, today, 0, call, state.packets, nowIso),
    c.db
      .prepare("INSERT OR REPLACE INTO call_days (for_date, market_read, picks, model, input_tokens, output_tokens, cost_cents, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(today, call.marketRead, call.picks.length ? call.picks.map((p) => p.symbol).join(",") : null, d.result.model, d.result.inputTokens, d.result.outputTokens, d.cost, nowIso),
  ]);
  await save(c, { ...state, step: "done", packets: [] });

  const bought = await actOnPicks(c, today, call, "CLAUDE'S MORNING CALL", await rulesLine(c, today));
  if (bought.length) await c.db.prepare("UPDATE call_days SET bought = ? WHERE for_date = ?").bind(bought.join(","), today).run();
}

// ---- shared by the morning call and midday looks -----------------------------------------------

export interface Decision {
  result: ClaudeResult;
  cost: number;
}

/** One request to Claude. `lead` lines go ahead of the dated end-of-day readings. Throws when Claude does not answer properly. */
export async function decide(c: CallCtx, today: string, packets: Packet[], maxPicks: number, lead: string[]): Promise<Decision> {
  const model = String(c.settings.claude_model ?? "claude-opus-5-5");
  // A reading that failed to load is simply absent.
  const backdrop = [...lead, ...backdropLines(await loadDrivers(c.db).catch(() => [])), ...(await recordLines(c.db, c.mode).catch(() => []))];
  const result = await (c.ask ?? askClaude)(c.anthropicKey as string, model, today, packets, maxPicks, backdrop, c.settings.shorts_on === true);
  const cost = costCents(result.inputTokens, result.outputTokens, Number(c.settings.claude_input_cents_per_mtok ?? 500), Number(c.settings.claude_output_cents_per_mtok ?? 2500));
  return { result, cost };
}

/**
 * Claude's own graded results, shown to it on every call so it can calibrate: how often its direction
 * calls were right after 3 days, how its picks did against the stocks it passed on, and its latest
 * closed news bets. Left out until there are at least 5 graded views.
 */
export async function recordLines(db: D1Database, mode: string): Promise<string[]> {
  const r = await db
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM calls WHERE expected IN ('up', 'down') AND ret_3d IS NOT NULL) AS graded,
         (SELECT COUNT(*) FROM calls WHERE ret_3d IS NOT NULL AND ((expected = 'up' AND ret_3d > 0) OR (expected = 'down' AND ret_3d < 0))) AS right,
         (SELECT AVG(CASE WHEN verdict = 'short' THEN -ret_3d ELSE ret_3d END) FROM calls WHERE picked = 1 AND ret_3d IS NOT NULL) AS pick_avg,
         (SELECT COUNT(*) FROM calls WHERE picked = 1 AND ret_3d IS NOT NULL) AS picks,
         (SELECT AVG(ret_3d) FROM calls WHERE picked = 0 AND ret_3d IS NOT NULL) AS pass_avg`,
    )
    .first<{ graded: number; right: number; pick_avg: number | null; picks: number; pass_avg: number | null }>();
  if (!r || r.graded < 5) return [];
  const pct = (x: number) => `${x >= 0 ? "+" : ""}${(x * 100).toFixed(1)}%`;
  const out = [`Your record: your up-or-down calls were right ${r.right} of ${r.graded} times, judged 3 trading days later.`];
  if (r.picks > 0 && r.pick_avg !== null && r.pass_avg !== null) out.push(`Your record: the ${r.picks} stocks you picked moved ${pct(r.pick_avg)} on average in your direction over 3 days; the ones you passed on moved ${pct(r.pass_avg)}.`);
  const { results } = await db
    .prepare("SELECT symbol, side, entry_cents, exit_cents, exit_reason, pnl_cents FROM trades WHERE mode = ? AND sleeve = 'news_bet' AND status = 'closed' ORDER BY closed_at DESC LIMIT 5")
    .bind(mode)
    .all<{ symbol: string; side: string; entry_cents: number; exit_cents: number; exit_reason: string; pnl_cents: number }>();
  if (results.length) {
    const words: Record<string, string> = { stop: "stopped out", target: "hit its target", time: "ran out of time", manual: "sold by hand" };
    out.push(`Your record: latest news bets: ${results.map((t) => `${t.symbol} ${t.side}, ${words[t.exit_reason] ?? t.exit_reason}, ${pct(((t.exit_cents / t.entry_cents) - 1) * (t.side === "short" ? -1 : 1))}`).join("; ")}.`);
  }
  return out;
}

/** One row per view, picked or not, so every view is scored. `look` is 0 for the morning call, 1 and up for midday looks. */
export function viewRows(db: D1Database, today: string, look: number, call: DailyCall, packets: Packet[], nowIso: string): D1PreparedStatement[] {
  const packetOf = new Map(packets.map((p) => [p.symbol, p]));
  const pickOf = new Map(call.picks.map((p) => [p.symbol, p]));
  return call.candidates.map((v) => {
    const p = pickOf.get(v.symbol);
    return db
      .prepare("INSERT OR IGNORE INTO calls (for_date, symbol, look, picked, verdict, expected, confidence, reason, hold_days, thesis, wrong_if, context, price_cents, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(today, v.symbol, look, p ? 1 : 0, v.verdict, v.expected, v.confidence, v.reason, p?.holdDays ?? null, p?.thesis ?? null, p?.wrongIf ?? null, JSON.stringify(packetOf.get(v.symbol) ?? null), Math.round((packetOf.get(v.symbol)?.price ?? 0) * 100), nowIso);
  });
}

/**
 * After the views are recorded: tell Telegram, then buy the picks or queue them for approval.
 * Returns the symbols actually bought.
 */
export async function actOnPicks(c: CallCtx, today: string, call: DailyCall, title: string, after = ""): Promise<string[]> {
  const tail = after ? `\n\n${after}` : "";
  const nowIso = c.now.toISOString();
  const views = call.candidates.map((v) => `${v.symbol} ${v.expected} (${v.confidence}/5)`).join(", ");
  if (call.picks.length === 0) {
    await c.notify("daily_call", `${title}\nNo news bet from Claude.\n\n${call.marketRead}\n\nViews: ${views}${tail}`);
    return [];
  }

  // With approvals on, each pick waits for a tap in Telegram instead of being bought now.
  if (c.settings.approve_news_bets === true) {
    const pending: PendingBet[] = call.picks.map((p) => ({ id: `${today}:${p.symbol}`, date: today, symbol: p.symbol, side: p.side, holdDays: p.holdDays, targetPct: p.targetPct, stopPct: p.stopPct, thesis: p.thesis, wrongIf: p.wrongIf, status: "waiting", askedAt: nowIso }));
    // Keep today's earlier bets on the list: a midday look must not wipe a morning pick still waiting.
    const earlier = ((Array.isArray(c.settings.pending_bets) ? c.settings.pending_bets : []) as PendingBet[]).filter((b) => b.date === today && !pending.some((p) => p.id === b.id));
    await setStatus(c.db, "pending_bets", [...earlier, ...pending]);
    await c.notify("daily_call", `${title}\n${call.marketRead}\n\nViews: ${views}\n\n${pending.length} pick${pending.length === 1 ? "" : "s"} waiting for your tap below.${tail}`);
    for (const p of pending) {
      await c.notify(
        "bet_waiting",
        `APPROVE? ${verb(p)} ${p.symbol}, ${plan(p)}.\n${p.thesis}\nWrong if: ${p.wrongIf}\nExpires in ${NEWS_BET.approvalMinutes} minutes.`,
        "info",
        [[{ text: `Approve ${p.symbol}`, data: `approve:${p.id}` }, { text: "Skip", data: `skip:${p.id}` }]],
      );
    }
    return [];
  }

  const lines: string[] = [];
  const bought: string[] = [];
  for (const p of call.picks) {
    const res = await buyPick(c, p);
    if (res.placed) bought.push(p.symbol);
    lines.push(`${verb(p)} ${p.symbol}, ${plan(p)}. ${p.thesis}\nWrong if: ${p.wrongIf}\n${res.outcome}`);
  }
  await c.notify("daily_call", `${title}\n${call.marketRead}\n\n${lines.join("\n\n")}\n\nViews: ${views}${tail}`);
  return bought;
}

/**
 * Claude's call covers news bets only. The price rules trade on their own, so the morning message
 * says what they did: otherwise "no news bet" next to three buys reads as a contradiction.
 */
export async function rulesLine(c: CallCtx, today: string): Promise<string> {
  const marks = MECHANICAL_SLEEVES.map(() => "?").join(", ");
  const { results } = await c.db
    .prepare(`SELECT symbol, side FROM trades WHERE mode = ? AND shadow = 0 AND status != 'cancelled' AND sleeve IN (${marks}) AND substr(created_at, 1, 10) = ? ORDER BY id`)
    .bind(c.mode, ...MECHANICAL_SLEEVES, today)
    .all<{ symbol: string; side: string }>();
  const lead = "Separate from this, the price rules trade on their own.";
  if (results.length === 0) return `${lead} Nothing from them so far today.`;
  const names = (side: string) => results.filter((t) => t.side === side).map((t) => t.symbol).join(", ");
  const did = [names("long") && `bought ${names("long")}`, names("short") && `shorted ${names("short")}`].filter(Boolean).join(" and ");
  return `${lead} So far today they ${did}.`;
}

/** The exit plan in a few words: "target +4.0%, stop -3.0%, 2 days at most". */
const plan = (p: { side?: "long" | "short"; targetPct?: number; stopPct?: number; holdDays: number }) => {
  const dir = p.side === "short" ? -1 : 1;
  const signed = (x: number) => `${x >= 0 ? "+" : "-"}${Math.abs(x * 100).toFixed(1)}%`;
  return [p.targetPct ? `target ${signed(dir * p.targetPct)}` : null, p.stopPct ? `stop ${signed(-dir * p.stopPct)}` : null, `${p.holdDays} day${p.holdDays === 1 ? "" : "s"} at most`].filter(Boolean).join(", ");
};
const verb = (p: { side?: "long" | "short" }) => (p.side === "short" ? "SHORT" : "BUY");

export interface PendingBet {
  id: string;
  date: string;
  symbol: string;
  /** Missing on bets queued before shorting existed: those are buys. */
  side?: "long" | "short";
  holdDays: number;
  /** Missing on bets queued before exit plans existed. */
  targetPct?: number;
  stopPct?: number;
  thesis: string;
  wrongIf: string;
  status: "waiting" | "approved" | "skipped" | "expired";
  askedAt: string;
}

/**
 * The stop and bet size for a news bet. The stop is Claude's, widened to at least 1.5 times the stock's
 * typical daily range (capped at 8%). The bet shrinks to match, so a stop-out costs at most 5% of a full
 * bet. Without price history it falls back to Claude's stop, capped at 5%, and a full bet.
 */
export async function newsBetStop(c: Pick<EngineCtx, "broker" | "now">, symbol: string, claudeStop: number | undefined): Promise<{ stopPct: number; betScale: number; atr: number | null }> {
  const asked = claudeStop ?? NEWS_BET.stopPct;
  const bars = (await loadBars(c, [symbol], 40).catch(() => ({}) as Record<string, Bar[]>))[symbol] ?? [];
  const atr = atrPct(bars);
  if (atr === null) return { stopPct: Math.min(NEWS_BET.stopPct, asked), betScale: 1, atr: null };
  return sizeForStop(asked, atr);
}

/** The arithmetic behind newsBetStop, on its own so it can be tested. */
export function sizeForStop(claudeStop: number, atr: number): { stopPct: number; betScale: number; atr: number } {
  const stopPct = Math.min(NEWS_BET.maxStopPct, Math.max(claudeStop, NEWS_BET.atrStopMultiple * atr, 0.015));
  const betScale = Math.min(1, NEWS_BET.stopPct / stopPct);
  return { stopPct: Math.round(stopPct * 10000) / 10000, betScale: Math.round(betScale * 1000) / 1000, atr: Math.round(atr * 10000) / 10000 };
}

/** Places one pick (a buy, or a short) through the guardrails, at the price right now. */
async function buyPick(c: EngineCtx, p: { symbol: string; side?: "long" | "short"; holdDays: number; targetPct?: number; stopPct?: number; thesis: string; wrongIf: string }): Promise<{ placed: boolean; outcome: string }> {
  const held = await c.db.prepare("SELECT 1 FROM trades WHERE mode = ? AND shadow = 0 AND symbol = ? AND status IN ('pending_entry', 'open', 'pending_exit') LIMIT 1").bind(c.mode, p.symbol).first();
  if (held) return { placed: false, outcome: "Not bought: already holding it." };
  const price = freshPrice(c, (await c.broker.latestPrices([p.symbol]))[p.symbol]);
  if (!price) return { placed: false, outcome: "Not bought: no fresh price." };
  const { stopPct, betScale, atr } = await newsBetStop(c, p.symbol, p.stopPct);
  const res = await enter(
    c,
    {
      symbol: p.symbol, side: p.side ?? "long", sleeve: NEWS_BET.sleeve, dataAgeDays: 0,
      stopPct, betScale, targetPct: p.targetPct, maxHoldDays: p.holdDays,
      label: `News bet${p.side === "short" ? " (short)" : ""}, ${p.holdDays}-day hold: ${p.thesis}`.slice(0, 300),
      signal: { rule: "news_bet", side: p.side ?? "long", thesis: p.thesis, wrongIf: p.wrongIf, holdDays: p.holdDays, targetPct: p.targetPct ?? null, stopPct: p.stopPct ?? null, atrPct: atr, usedStopPct: stopPct, betScale },
    },
    price.price,
  );
  return { placed: res.placed, outcome: res.placed ? `${p.side === "short" ? "Short" : "Buy"} order sent (${c.mode}).` : `Not bought: ${(res.reasons ?? []).join(", ")}.` };
}

/**
 * Handles a tap on Approve or Skip. `entriesOpen` is whether the market is open and past the opening delay.
 * Returns a sentence to send back. Safe to call twice: a bet is only ever decided once.
 */
export async function decidePending(c: EngineCtx, id: string, approve: boolean, entriesOpen: boolean): Promise<string> {
  const list = (Array.isArray(c.settings.pending_bets) ? c.settings.pending_bets : []) as PendingBet[];
  const bet = list.find((b) => b.id === id);
  if (!bet) return "That bet is no longer on the list.";
  if (bet.status !== "waiting") return `${bet.symbol} was already ${bet.status}.`;

  const today = eastern(c.now.getTime()).date;
  const ageMin = (c.now.getTime() - Date.parse(bet.askedAt)) / 60_000;
  let reply: string;
  if (bet.date !== today || ageMin > NEWS_BET.approvalMinutes) {
    bet.status = "expired";
    reply = `${bet.symbol} expired: the call was more than ${NEWS_BET.approvalMinutes} minutes ago, and the price has moved on.`;
  } else if (!approve) {
    bet.status = "skipped";
    reply = `Skipped ${bet.symbol}. It is still scored like any other view.`;
  } else if (!entriesOpen) {
    return `The market is not open for new bets right now, so ${bet.symbol} was not bought. It is still waiting.`;
  } else {
    bet.status = "approved";
    await setStatus(c.db, "pending_bets", list); // decided before buying, so a second tap cannot buy twice
    const res = await buyPick(c, bet);
    if (res.placed) await c.db.prepare("UPDATE call_days SET bought = CASE WHEN bought IS NULL OR bought = '' THEN ?1 ELSE bought || ',' || ?1 END WHERE for_date = ?2").bind(bet.symbol, today).run();
    return `Approved ${bet.symbol}. ${res.outcome}`;
  }
  await setStatus(c.db, "pending_bets", list);
  return reply;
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
