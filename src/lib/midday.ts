// Midday looks: after the morning call, Claude can be asked again when something happens.
//
// Every five minutes the bot checks the watched stocks for three things:
//   - a new alert-level headline
//   - a sudden move (2% or more inside about 15 minutes)
//   - a big move on the day (4% or more than the S&P 500's own move) in a stock Claude has not looked at today
// A headline or a sudden move starts a look at once. A big move waits until 45 minutes after the last look,
// and whatever else crossed the line in the meantime goes into the same look.
// A look is: up to three stocks, the same context packet as the morning, one request to Claude.
//
// A trigger never buys anything by itself. It only decides when Claude is asked. Looks are capped per day
// (3 unless changed), and a trigger that arrives after the cap is logged, not looked at, so the
// triggers can be tuned from what they would have done.

import { actOnPicks, buildPacket, todayOpen, decide, marketLines, monthSpendCents, NEWS_BET, pct, pricesFor, viewRows, type CallCtx, type CallState, type Candidate, type Decision } from "./call";
import type { Packet } from "./claude";
import { logEvent, setStatus } from "./db";
import { freshPrice } from "./engine";
import { WATCHED } from "./rules";
import { eastern, easternDayStart } from "./time";

export const MIDDAY = {
  everyMinutes: 5,
  /** The price to compare against for "sudden" is replaced this often. */
  anchorMinutes: 15,
  /** An anchor older than this is too old to call a move sudden. */
  anchorMaxMinutes: 40,
  suddenPct: 0.02,
  /** Measured against the S&P 500's move today, so a stock rising with the whole market does not count. */
  bigMovePct: 0.04,
  /** A big move on its own waits this long after the last look. Headlines and sudden moves do not wait. */
  bigMoveGapMinutes: 45,
  /** This many of the day's looks are kept for headlines and sudden moves. Big moves cannot use them. */
  keptForUrgent: 2,
  /** Stocks per look. */
  perLook: 3,
  /** No new looks after 3:30 PM Eastern: too little time left to act. */
  lastMinute: 15 * 60 + 30,
} as const;

interface Look {
  n: number;
  reason: string;
  candidates: Candidate[];
  packets: Packet[];
  next: number;
  attempts: number;
  market: string[];
}

export interface MiddayState {
  date: string;
  /** Looks started today. */
  used: number;
  /** Triggers that arrived after the cap, or with no bets left. */
  missed: number;
  /** The newest headline already checked. */
  seenHeadline: number;
  /** Stocks that have already set off a trigger today. Each sets one off once. */
  flagged: string[];
  anchor?: { at: number; prices: Record<string, number> };
  /** When the last look started, in milliseconds. */
  lastLookAt?: number;
  look?: Look;
}

const clock = (minutes: number) => `${((Math.floor(minutes / 60) + 11) % 12) + 1}:${String(minutes % 60).padStart(2, "0")} ${minutes >= 720 ? "PM" : "AM"}`;
const save = (c: CallCtx, st: MiddayState) => setStatus(c.db, "midday", st);

export async function runMidday(c: CallCtx): Promise<void> {
  const et = eastern(c.now.getTime());
  const today = et.date;
  const morning = c.settings.call as CallState | undefined;
  if (morning?.date !== today || morning.step !== "done") return; // the morning call goes first
  if (!c.anthropicKey || (c.settings.sleeves as Record<string, boolean> | undefined)?.news_bet !== true) return;
  const cap = Number(c.settings.midday_looks_per_day ?? 5);
  if (cap <= 0) return;

  let st = c.settings.midday as MiddayState | undefined;
  if (st?.date === today && st.look) return advance(c, st, today, cap);
  if (et.minutes > MIDDAY.lastMinute || c.now.getUTCMinutes() % MIDDAY.everyMinutes !== 0) return;

  const newest = (await c.db.prepare("SELECT COALESCE(MAX(id), 0) AS id FROM headlines").first<{ id: number }>())?.id ?? 0;
  // First check of the day: start from here. The morning call already saw the earlier headlines.
  if (!st || st.date !== today) st = { date: today, used: 0, missed: 0, seenHeadline: newest, flagged: [] };

  // 1. New alert-level headlines on watched stocks.
  const watch = new Set<string>(WATCHED);
  const news = new Map<string, string>();
  if (newest > st.seenHeadline) {
    const { results } = await c.db
      .prepare("SELECT symbols, headline FROM headlines WHERE id > ? AND tier = 'alert' ORDER BY id DESC LIMIT 30")
      .bind(st.seenHeadline)
      .all<{ symbols: string | null; headline: string }>();
    for (const h of results) {
      let symbols: string[] = [];
      try {
        symbols = JSON.parse(h.symbols ?? "[]");
      } catch {
        continue;
      }
      for (const s of symbols) if (watch.has(s) && !news.has(s)) news.set(s, `new headline: "${h.headline.slice(0, 140)}"`);
    }
    st.seenHeadline = newest;
  }

  // 2. Prices: sudden moves against the anchor, and big moves on the day.
  const prices = await pricesFor(c, WATCHED);
  const { results: seen } = await c.db.prepare("SELECT DISTINCT symbol FROM calls WHERE for_date = ?").bind(today).all<{ symbol: string }>();
  const viewed = new Set(seen.map((r) => r.symbol));
  const anchorAge = st.anchor ? (c.now.getTime() - st.anchor.at) / 60_000 : Infinity;
  // The S&P 500's own move today. Without it, a big move is measured from zero, as before.
  let marketMove = 0;
  try {
    const spy = freshPrice(c, (await c.broker.latestPrices(["SPY"])).SPY);
    if (spy?.prevClose) marketMove = spy.price / spy.prevClose - 1;
  } catch {
    // Carry on without it.
  }
  const fresh: Record<string, number> = {};
  const found: (Candidate & { score: number; urgent: boolean })[] = [];
  for (const symbol of WATCHED) {
    const p = freshPrice(c, prices[symbol]);
    if (!p) continue;
    fresh[symbol] = p.price;
    if (st.flagged.includes(symbol)) continue;
    const move = p.prevClose ? p.price / p.prevClose - 1 : null;
    const base = anchorAge <= MIDDAY.anchorMaxMinutes ? st.anchor?.prices[symbol] : undefined;
    const sudden = base ? p.price / base - 1 : 0;
    const why: string[] = [];
    let score = 0;
    const headline = news.get(symbol);
    if (headline) (why.push(headline), (score += 3));
    if (Math.abs(sudden) >= MIDDAY.suddenPct) (why.push(`${pct(sudden)} in the last ${Math.round(anchorAge)} minutes`), (score += 2 + Math.min(2, Math.abs(sudden) / MIDDAY.suddenPct)));
    const urgent = why.length > 0;
    const excess = move === null ? 0 : move - marketMove;
    if (Math.abs(excess) >= MIDDAY.bigMovePct && !viewed.has(symbol)) (why.push(`a big move not looked at yet today, ${pct(excess)} against the S&P 500`), (score += 1 + Math.min(2, Math.abs(excess) / MIDDAY.bigMovePct)));
    if (why.length === 0) continue;
    if (move !== null) why.push(`${pct(move)} today`);
    found.push({ symbol, price: p.price, why: why.join("; "), open: todayOpen(p, eastern(c.now.getTime()).date), prevClose: p.prevClose, score, urgent });
  }
  if (anchorAge >= MIDDAY.anchorMinutes) st.anchor = { at: c.now.getTime(), prices: fresh };

  if (found.length === 0) return save(c, st);

  // Big moves on their own are not urgent: hold them until the gap since the last look has passed.
  // They are not marked as used, so they come back at the next check, together with anything new.
  const sinceLook = st.lastLookAt ? (c.now.getTime() - st.lastLookAt) / 60_000 : Infinity;
  if (sinceLook < MIDDAY.bigMoveGapMinutes && !found.some((x) => x.urgent)) return save(c, st);

  found.sort((a, b) => b.score - a.score);
  const chosen = found.slice(0, MIDDAY.perLook).map(({ symbol, price, why, open, prevClose }) => ({ symbol, price, why, open, prevClose }));
  st.flagged.push(...chosen.map((x) => x.symbol));
  const reason = chosen.map((x) => `${x.symbol} (${x.why})`).join("; ");

  // Reasons not to look. Each is logged with what set it off, so the triggers can be tuned later.
  const budget = Number(c.settings.claude_budget_cents ?? 500);
  // Big moves may not use the last looks of the day: those are kept for a headline or a sudden move.
  const kept = Math.min(MIDDAY.keptForUrgent, cap - 1);
  const blocked =
    st.used >= cap ? `today's ${cap} midday looks are used up`
    : !found.some((x) => x.urgent) && st.used >= cap - kept ? `the last ${kept} of today's ${cap} looks are kept for headlines and sudden moves`
    : (await betsLeft(c)) <= 0 ? "no news bets left today"
    : (await monthSpendCents(c.db, today)) >= budget ? "this month's Claude budget is used up"
    : null;
  if (blocked) {
    st.missed++;
    await logEvent(c.db, "info", "look_skipped", { text: `Midday trigger at ${clock(et.minutes)} ET not looked at (${blocked}): ${reason}` });
    return save(c, st);
  }

  st.used++;
  st.lastLookAt = c.now.getTime();
  st.look = { n: st.used, reason, candidates: chosen, packets: [], next: 0, attempts: 0, market: await marketLines(c) };
  await logEvent(c.db, "info", "look_started", { text: `Midday look ${st.used} of ${cap} at ${clock(et.minutes)} ET: ${reason}` });
  await save(c, st);
}

/** News bets still allowed today. */
async function betsLeft(c: CallCtx): Promise<number> {
  const row = await c.db
    .prepare("SELECT COUNT(*) AS n FROM trades WHERE mode = ? AND shadow = 0 AND status != 'cancelled' AND sleeve = ? AND created_at >= ?")
    .bind(c.mode, NEWS_BET.sleeve, easternDayStart(c.now.getTime()).toISOString())
    .first<{ n: number }>();
  return Number(c.settings.news_bets_per_day ?? 1) - (row?.n ?? 0);
}

/** One step of a look in progress: context for one stock per tick, then the request to Claude. */
async function advance(c: CallCtx, st: MiddayState, today: string, cap: number): Promise<void> {
  const look = st.look as Look;
  if (look.next < look.candidates.length) {
    const packet = await buildPacket(c, look.candidates[look.next], today);
    if (packet) look.packets.push(packet);
    look.next++;
    return save(c, st);
  }

  const drop = async (note: string, warn = false) => {
    delete st.look;
    await save(c, st);
    await logEvent(c.db, warn ? "warn" : "info", "look_dropped", { text: `Midday look ${look.n} dropped: ${note}` });
  };
  if (look.packets.length === 0) return drop("not enough price history on these stocks.");
  const left = await betsLeft(c);
  if (left <= 0) return drop("no news bets left today.");

  const et = eastern(c.now.getTime());
  let d: Decision;
  try {
    const lead = [`This is midday look ${look.n} at ${clock(et.minutes)} Eastern, not the morning call. It was triggered by: ${look.reason}.`, ...look.market];
    d = await decide(c, today, look.packets, Math.min(left, MIDDAY.perLook), lead);
  } catch (err) {
    look.attempts++;
    if (look.attempts >= NEWS_BET.maxAttempts) return drop(`Claude did not answer after ${NEWS_BET.maxAttempts} tries (${(err as Error).message}).`, true);
    return save(c, st);
  }

  const { call } = d.result;
  const nowIso = c.now.toISOString();
  // Record first and clear the look. Only then place orders, so a crash can never buy twice.
  await c.db.batch([
    ...viewRows(c.db, today, look.n, call, look.packets, nowIso),
    c.db
      .prepare("INSERT OR REPLACE INTO looks (for_date, look, reason, market_read, picks, model, input_tokens, output_tokens, cost_cents, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(today, look.n, look.reason, call.marketRead, call.picks.length ? call.picks.map((p) => p.symbol).join(",") : null, d.result.model, d.result.inputTokens, d.result.outputTokens, d.cost, nowIso),
  ]);
  delete st.look;
  await save(c, st);

  const bought = await actOnPicks(c, today, call, `MIDDAY LOOK ${look.n} OF ${cap}\nSet off by: ${look.reason}`);
  if (bought.length) await c.db.prepare("UPDATE looks SET bought = ? WHERE for_date = ? AND look = ?").bind(bought.join(","), today, look.n).run();
}
