// Telegram as a remote control: commands and button taps.
//
// The bot ASKS Telegram for new messages once a minute. It never accepts incoming calls,
// so there is no public address to protect and no hole in the login wall.
// The cost is speed: a tap takes effect within about a minute.
//
// Only the configured chat is obeyed. Anything from anyone else is ignored.

import { decidePending } from "./call";
import { requestClose, resetKillSwitch, setPaused } from "./controls";
import { logEvent, setStatus } from "./db";
import type { Button, EngineCtx } from "./engine";
import type { TgUpdate } from "./telegram";

export interface ControlCtx extends EngineCtx {
  chatId: string;
  /** Market open and past the opening delay. */
  entriesOpen: boolean;
  tg: {
    updates(offset?: number): Promise<TgUpdate[]>;
    send(text: string, chatId?: string, buttons?: Button[][]): Promise<unknown>;
    answer(callbackId: string, text?: string): Promise<unknown>;
  };
}

const money = (cents: number) => `${cents < 0 ? "-" : ""}$${(Math.abs(cents) / 100).toFixed(2)}`;
const HELP = "Commands:\n/status  how the bot is doing\n/positions  what it holds\n/pause  stop new bets\n/resume  allow new bets again\n\nA tap or command takes effect within about a minute.";

export async function pollTelegram(c: ControlCtx): Promise<number> {
  const saved = c.settings.telegram_offset;
  if (typeof saved !== "number") {
    // First run: skip whatever is already waiting (old setup messages) and start from here.
    const backlog = await c.tg.updates();
    await setStatus(c.db, "telegram_offset", backlog.length ? backlog[backlog.length - 1].update_id + 1 : 0);
    return 0;
  }

  const updates = await c.tg.updates(saved);
  let handled = 0;
  for (const u of updates) {
    // Move past this update first. If handling it fails, it is not retried forever.
    await setStatus(c.db, "telegram_offset", u.update_id + 1);
    const from = u.callback_query ? (u.callback_query.message?.chat.id ?? u.callback_query.from.id) : u.message?.chat.id;
    if (String(from) !== String(c.chatId)) continue; // not the owner: ignore without replying

    try {
      if (u.callback_query) {
        const reply = await act(c, u.callback_query.data ?? "");
        await c.tg.answer(u.callback_query.id).catch(() => {});
        await c.tg.send(reply.text, c.chatId, reply.buttons);
      } else if (u.message?.text) {
        const reply = await command(c, u.message.text.trim());
        await c.tg.send(reply.text, c.chatId, reply.buttons);
      }
      handled++;
    } catch (err) {
      await logEvent(c.db, "warn", "telegram_control_failed", { text: (err as Error).message });
      await c.tg.send(`That did not work: ${(err as Error).message}`, c.chatId).catch(() => {});
    }
  }
  return handled;
}

interface Reply {
  text: string;
  buttons?: Button[][];
}

async function command(c: ControlCtx, text: string): Promise<Reply> {
  const word = text.split(/[\s@]/)[0].toLowerCase();
  if (word === "/status" || word === "/start") return status(c);
  if (word === "/positions") return positions(c);
  if (word === "/pause") return act(c, "pause");
  if (word === "/resume") return act(c, "resume");
  return { text: HELP };
}

/** A button tap, or a command that maps to one. */
async function act(c: ControlCtx, data: string): Promise<Reply> {
  const [verb, ...rest] = data.split(":");
  const arg = rest.join(":");

  if (verb === "pause" || verb === "resume") {
    const paused = verb === "pause";
    await setPaused(c.db, paused, "Telegram");
    c.settings.paused = paused;
    await logEvent(c.db, "info", paused ? "paused" : "resumed", { text: `${paused ? "Paused" : "Resumed"} from Telegram.` });
    return { text: paused ? "Paused. No new bets. Open positions keep their stops and exits." : "Resumed. New bets are allowed again.", buttons: [[paused ? { text: "Resume", data: "resume" } : { text: "Pause", data: "pause" }]] };
  }
  if (verb === "reset_kill") {
    if (c.settings.kill_switch_tripped !== true) return { text: "The kill switch is not tripped." };
    await resetKillSwitch(c.db, c.bookEquityCents, "Telegram");
    await logEvent(c.db, "warn", "kill_switch_reset", { text: "Kill switch reset from Telegram." });
    return { text: "Kill switch reset. The bot is still paused: tap Resume when you are ready.", buttons: [[{ text: "Resume", data: "resume" }]] };
  }
  if (verb === "sell") {
    const res = await requestClose(c.db, c.mode, Number(arg));
    return { text: res.ok ? `Selling ${res.symbol}. It goes out on the next pass while the market is open, and you will get the fill.` : `Not sold: ${res.reason}.` };
  }
  if (verb === "approve" || verb === "skip") return { text: await decidePending(c, arg, verb === "approve", c.entriesOpen) };
  if (verb === "status") return status(c);
  if (verb === "positions") return positions(c);
  return { text: HELP };
}

async function status(c: ControlCtx): Promise<Reply> {
  const s = c.settings;
  const state = s.kill_switch_tripped === true ? "KILL SWITCH TRIPPED" : s.paused === true ? "PAUSED" : "RUNNING";
  const open = await c.db.prepare("SELECT COUNT(*) AS n FROM trades WHERE mode = ? AND shadow = 0 AND status IN ('pending_entry', 'open', 'pending_exit')").bind(c.mode).first<{ n: number }>();
  const start = Number(s.starting_capital_cents ?? 250_000);
  const lines = [
    `${state} (${c.mode})`,
    `Book: ${money(c.bookEquityCents)} (${c.bookEquityCents - start >= 0 ? "+" : ""}${money(c.bookEquityCents - start)} since start)`,
    `Open positions: ${open?.n ?? 0} of ${s.max_open ?? "?"}`,
  ];
  const row: Button[] = [s.paused === true ? { text: "Resume", data: "resume" } : { text: "Pause", data: "pause" }, { text: "Positions", data: "positions" }];
  return { text: lines.join("\n"), buttons: s.kill_switch_tripped === true ? [[{ text: "Reset kill switch", data: "reset_kill" }], row] : [row] };
}

const SLEEVE_WORDS: Record<string, string> = { rule_c: "dip rule, ETF", rule_c_stocks: "dip rule, stock", rule_c_short: "rally rule, short", candles: "candle rule", news_bet: "Claude's news bet" };

async function positions(c: ControlCtx): Promise<Reply> {
  const { results } = await c.db
    .prepare("SELECT id, symbol, side, status, sleeve, entry_cents, stop_cents, notional_cents FROM trades WHERE mode = ? AND shadow = 0 AND status IN ('pending_entry', 'open', 'pending_exit') ORDER BY id")
    .bind(c.mode)
    .all<{ id: number; symbol: string; side: string; status: string; sleeve: string; entry_cents: number | null; stop_cents: number | null; notional_cents: number | null }>();
  if (results.length === 0) return { text: "No open positions." };
  const word: Record<string, string> = { pending_entry: "opening", open: "holding", pending_exit: "closing" };
  const text = results.map((t) => `${t.symbol}${t.side === "short" ? " (short)" : ""}: ${word[t.status]}, ${money(t.notional_cents ?? 0)}${t.entry_cents ? ` at ${money(t.entry_cents)}` : ""}${t.stop_cents ? `, stop ${money(t.stop_cents)}` : ""} (${SLEEVE_WORDS[t.sleeve] ?? t.sleeve})`).join("\n");
  const buttons = results.filter((t) => t.status === "open").map((t) => [{ text: `${t.side === "short" ? "Cover" : "Sell"} ${t.symbol}`, data: `sell:${t.id}` }]);
  return { text, buttons };
}
