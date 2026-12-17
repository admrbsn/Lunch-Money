// Everything a human can change at runtime, in one place.
// The dashboard and the Telegram buttons both go through here, so the rules are the same in both.

import { getSettings, setSetting, setStatus } from "./db";

type Range = { kind: "number"; min: number; max: number; label: string };
type Flag = { kind: "flag"; label: string };

/** The settings a human may edit, with hard limits. Anything not listed here cannot be changed from outside. */
export const EDITABLE: Record<string, Range | Flag> = {
  position_cents: { kind: "number", min: 1_000, max: 50_000, label: "Bet size" },
  max_open: { kind: "number", min: 1, max: 20, label: "Max open positions" },
  max_per_sector: { kind: "number", min: 1, max: 10, label: "Max open per sector" },
  max_new_trades_per_day: { kind: "number", min: 0, max: 5, label: "Rule bets a day, per rule" },
  news_bets_per_day: { kind: "number", min: 0, max: 5, label: "News bets a day" },
  midday_looks_per_day: { kind: "number", min: 0, max: 5, label: "Midday looks a day" },
  weekly_loss_limit_cents: { kind: "number", min: 1_000, max: 50_000, label: "Weekly loss limit" },
  kill_switch_drawdown_cents: { kind: "number", min: 5_000, max: 100_000, label: "Kill switch drop" },
  claude_budget_cents: { kind: "number", min: 100, max: 10_000, label: "Claude monthly budget" },
  approve_news_bets: { kind: "flag", label: "News bets wait for approval" },
  rule_c_on: { kind: "flag", label: "Dip buys: ETFs" },
  stock_dips_on: { kind: "flag", label: "Dip buys: stocks" },
  candles_on: { kind: "flag", label: "Candle buys" },
  stock_shorts_on: { kind: "flag", label: "Rally shorts" },
  news_bets_on: { kind: "flag", label: "News bets" },
  shorts_on: { kind: "flag", label: "Shorting" },
};

/** Sleeve switches live inside one settings value. These two names map onto it. */
const SLEEVE: Record<string, string> = { rule_c_on: "rule_c", news_bets_on: "news_bet", stock_dips_on: "rule_c_stocks", stock_shorts_on: "rule_c_short", candles_on: "candles" };

export interface ChangeResult {
  applied: string[];
  errors: string[];
}

/** Validates every change first. If any is invalid, nothing is saved. */
export async function applyChanges(db: D1Database, changes: Record<string, unknown>, who: string): Promise<ChangeResult> {
  const errors: string[] = [];
  const clean: [string, number | boolean][] = [];
  for (const [key, raw] of Object.entries(changes ?? {})) {
    const rule = EDITABLE[key];
    if (!rule) {
      errors.push(`${key} cannot be changed here`);
      continue;
    }
    if (rule.kind === "flag") {
      if (typeof raw !== "boolean") errors.push(`${rule.label} must be on or off`);
      else clean.push([key, raw]);
    } else {
      const n = Number(raw);
      if (!Number.isInteger(n) || n < rule.min || n > rule.max) errors.push(`${rule.label} must be a whole number from ${rule.min} to ${rule.max}`);
      else clean.push([key, n]);
    }
  }
  if (errors.length || clean.length === 0) return { applied: [], errors: errors.length ? errors : ["nothing to change"] };

  const settings = await getSettings(db);
  const sleeves = { ...((settings.sleeves ?? {}) as Record<string, boolean>) };
  let sleevesChanged = false;
  for (const [key, value] of clean) {
    if (SLEEVE[key]) {
      sleeves[SLEEVE[key]] = value as boolean;
      sleevesChanged = true;
    } else await setSetting(db, key, value, `changed from ${who}`);
  }
  if (sleevesChanged) await setSetting(db, "sleeves", sleeves, `changed from ${who}`);
  return { applied: clean.map(([k]) => k), errors: [] };
}

export async function setPaused(db: D1Database, paused: boolean, who: string): Promise<void> {
  await setSetting(db, "paused", paused, `${paused ? "paused" : "resumed"} from ${who}`);
}

/** Resets a tripped kill switch. The next drop is measured from the current book, and the bot stays paused. */
export async function resetKillSwitch(db: D1Database, bookEquityCents: number, who: string): Promise<void> {
  await setSetting(db, "kill_switch_tripped", false, `reset from ${who}`);
  await setStatus(db, "peak_equity_cents", bookEquityCents);
  await setSetting(db, "paused", true, "left paused after a kill switch reset");
}

/** Marks an open position to be sold. The engine sells it on its next pass while the market is open. */
export async function requestClose(db: D1Database, mode: string, tradeId: number): Promise<{ ok: boolean; symbol?: string; reason?: string }> {
  const t = await db.prepare("SELECT id, symbol, status FROM trades WHERE id = ? AND mode = ? AND shadow = 0").bind(tradeId, mode).first<{ id: number; symbol: string; status: string }>();
  if (!t) return { ok: false, reason: "no such position" };
  if (t.status !== "open") return { ok: false, symbol: t.symbol, reason: t.status === "pending_exit" ? "already being sold" : `it is ${t.status.replace("_", " ")}, not open` };
  await db.prepare("UPDATE trades SET close_requested = 1 WHERE id = ?").bind(tradeId).run();
  return { ok: true, symbol: t.symbol };
}
