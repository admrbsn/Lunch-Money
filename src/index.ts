import { AlpacaError, alpacaClient, checkAlpaca, type Bar } from "./lib/alpaca";
import { buildReport, buildReportV2, buildReportV3, buildReportV4, buildReportV5, DEFAULT_REPORT, UNIVERSE } from "./lib/backtest-report";
import { runDailyCall } from "./lib/call";
import { FED_DAYS_END, fedDays, fetchEarnings, fetchEconomic, saveCalendar, type CalendarRow } from "./lib/calendar";
import { fetchSeries, loadDrivers, saveReadings, SERIES } from "./lib/drivers";
import { applyChanges, EDITABLE, requestClose } from "./lib/controls";
import { getSettings, logEvent, setSetting, setStatus } from "./lib/db";
import { runTrading } from "./lib/engine";
import { killSwitchShouldTrip } from "./lib/guardrails";
import { INTRADAY, intradayReport, runSymbol, type SymbolResult } from "./lib/intraday";
import { groupOf, LOG_FILTERS, whereFor } from "./lib/log-groups";
import { runMidday } from "./lib/midday";
import { NEWS, pollNews } from "./lib/news";
import { notify, notifyThrottled } from "./lib/notify";
import { stageFor } from "./lib/ramp";
import { fetchShortInterest, saveShortInterest } from "./lib/finra";
import { fetchBuzz, type SocialSnapshot } from "./lib/social";
import { CANDLE_RULES, MORE_ETFS, TESTED_SLEEVES, RULE_PARAMS, RULES_V2, STOCKS, WATCHED } from "./lib/rules";
import { botEnabled, botStatus, liveTrading } from "./lib/switches";
import { eastern } from "./lib/time";
import { checkTelegram, telegramClient } from "./lib/telegram";
import { pollTelegram } from "./lib/telegram-control";

// DB, ASSETS, MODE, BOT_ENABLED and ALLOW_LIVE are typed from wrangler.jsonc (run `npm run types`).
// Secrets come from .dev.vars locally and stay optional until each integration is built.
export interface Env extends Cloudflare.Env {
  ALPACA_KEY_ID?: string;
  ALPACA_SECRET_KEY?: string;
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_CHAT_ID?: string;
  ANTHROPIC_API_KEY?: string;
  FINNHUB_API_KEY?: string;
  FRED_API_KEY?: string;
  /** Optional: a free FINRA "Public" API credential, only if FINRA's short interest data asks for one. */
  FINRA_CLIENT_ID?: string;
  FINRA_CLIENT_SECRET?: string;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const dollars = (cents: number) => `$${(cents / 100).toFixed(2)}`;

export default {
  /** The dashboard's API. Static files in /dashboard are served before this runs. */
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const { pathname } = url;

    try {
      // Changes must come from the dashboard itself. A form on some other website cannot press these buttons.
      if (request.method !== "GET" && !sameOrigin(request, url)) return json({ error: "cross-site request refused" }, 403);

      if (pathname === "/api/health") return json({ ok: true, mode: env.MODE, enabled: botEnabled(env) });

      // Open this in a browser after adding keys to .dev.vars. It never returns the keys.
      if (pathname === "/api/check/alpaca" && request.method === "GET") {
        const result = await checkAlpaca(env);
        return json(result, result.ok ? 200 : 503);
      }

      // Walks Telegram setup step by step. Sends one test message once everything is set.
      if (pathname === "/api/check/telegram" && request.method === "GET") {
        const result = await checkTelegram(env);
        return json(result, result.ok ? 200 : 503);
      }

      // The full bot log, a page at a time, newest first. `before` is the id to continue from.
      if (pathname === "/api/events" && request.method === "GET") {
        const q = new URL(request.url).searchParams;
        const limit = Math.min(200, Math.max(1, Number(q.get("limit")) || 100));
        const before = Number(q.get("before")) || 0;
        const where = whereFor(q.get("filter") ?? "all");
        const { results } = await env.DB.prepare(`SELECT id, level, kind, detail, created_at FROM events WHERE ${where.sql}${before > 0 ? " AND id < ?" : ""} ORDER BY id DESC LIMIT ?`)
          .bind(...where.binds, ...(before > 0 ? [before] : []), limit + 1)
          .all<{ id: number; level: string; kind: string; detail: string; created_at: string }>();
        return json({ events: results.slice(0, limit).map((e) => ({ ...e, group: groupOf(e.kind) })), more: results.length > limit, filters: LOG_FILTERS });
      }

      if (pathname === "/api/state" && request.method === "GET") {
        const settings = await getSettings(env.DB);
        const events = await env.DB.prepare(
          "SELECT id, level, kind, detail, created_at FROM events ORDER BY id DESC LIMIT 80",
        ).all();
        const trades = await env.DB.prepare(
          "SELECT id, sleeve, symbol, side, qty, status, entry_cents, stop_cents, target_cents, exit_cents, exit_reason, pnl_cents, notional_cents, opened_at, closed_at, created_at, close_requested, label " +
            "FROM trades WHERE shadow = 0 AND mode = ? AND status != 'cancelled' ORDER BY id DESC LIMIT 500",
        )
          .bind(liveTrading(env) ? "live" : "paper")
          .all();
        const headlines = await env.DB.prepare(
          "SELECT headline, url, group_id, phrase, tier, symbols, published_at FROM headlines ORDER BY id DESC LIMIT 20",
        ).all();
        const today = eastern(Date.now()).date;
        const calendar = await env.DB.prepare("SELECT date, kind, symbol, label, detail FROM calendar WHERE date >= ? ORDER BY date, kind LIMIT 12").bind(today).all();
        const callDays = await env.DB.prepare(
          "SELECT for_date, market_read, picks, bought, note, cost_cents FROM call_days ORDER BY for_date DESC LIMIT 5",
        ).all();
        const calls = await env.DB.prepare(
          "SELECT for_date, symbol, look, picked, verdict, expected, confidence, reason, hold_days, thesis, ret_1d, ret_3d, ret_5d FROM calls ORDER BY id DESC LIMIT 40",
        ).all();
        // The honest score: do Claude's picks beat the stocks it passed on, and does it call direction right?
        const score = await env.DB.prepare(
          `SELECT
             (SELECT COUNT(*) FROM calls) AS views,
             (SELECT COUNT(*) FROM calls WHERE picked = 1) AS picks,
             (SELECT AVG(CASE WHEN verdict = 'short' THEN -ret_3d ELSE ret_3d END) FROM calls WHERE picked = 1 AND ret_3d IS NOT NULL) AS pick_avg_3d,
             (SELECT AVG(ret_3d) FROM calls WHERE picked = 0 AND ret_3d IS NOT NULL) AS pass_avg_3d,
             (SELECT COUNT(*) FROM calls WHERE expected IN ('up', 'down') AND ret_3d IS NOT NULL) AS dir_graded,
             (SELECT COUNT(*) FROM calls WHERE ret_3d IS NOT NULL AND ((expected = 'up' AND ret_3d > 0) OR (expected = 'down' AND ret_3d < 0))) AS dir_right,
             (SELECT COALESCE(SUM(cost_cents), 0) FROM call_days WHERE for_date >= ?1) + (SELECT COALESCE(SUM(cost_cents), 0) FROM looks WHERE for_date >= ?1) AS month_cost_cents`,
        )
          .bind(`${today.slice(0, 7)}-01`)
          .first();
        // Current prices for open positions, so the page can show how each bet is doing. Best effort.
        const openSymbols = [...new Set((trades.results as { symbol: string; status: string }[]).filter((t) => t.status !== "closed").map((t) => t.symbol))];
        const quotes: Record<string, number> = {};
        let marketOpen: boolean | null = null;
        if (env.ALPACA_KEY_ID && env.ALPACA_SECRET_KEY) {
          try {
            const client = alpacaClient(env);
            marketOpen = (await client.clock()).is_open;
            for (const [sym, p] of Object.entries(await client.latestPrices(openSymbols))) quotes[sym] = p.price;
          } catch {
            // The page still works without prices.
          }
        }
        return json({
          quotes,
          marketOpen,
          pendingBets: Array.isArray(settings.pending_bets) ? settings.pending_bets : [],
          editable: EDITABLE,
          claudeReady: Boolean(env.ANTHROPIC_API_KEY),
          calendar: calendar.results,
          drivers: await loadDrivers(env.DB).catch(() => []),
          driversReady: Boolean(env.FRED_API_KEY),
          looks: (await env.DB.prepare("SELECT for_date, look, reason, market_read, picks, bought, cost_cents, created_at FROM looks ORDER BY id DESC LIMIT 10").all()).results,
          callDays: callDays.results,
          calls: calls.results,
          score,
          mode: liveTrading(env) ? "live" : "paper",
          enabled: botEnabled(env),
          status: botStatus(env, settings),
          paused: settings.paused === true,
          killSwitchTripped: settings.kill_switch_tripped === true,
          rampStage: settings.ramp_stage,
          stage: stageFor(Number(settings.ramp_stage)),
          // Which rule sets may use real money, and how the others are doing as shadow bets (live mode only).
          testedSleeves: TESTED_SLEEVES,
          shadow: (
            await env.DB.prepare(
              "SELECT sleeve, COUNT(*) AS n, SUM(CASE WHEN status = 'closed' THEN 1 ELSE 0 END) AS closed, SUM(CASE WHEN status = 'closed' AND pnl_cents > 0 THEN 1 ELSE 0 END) AS won, COALESCE(SUM(CASE WHEN status = 'closed' THEN pnl_cents END), 0) AS pnl FROM trades WHERE shadow = 1 AND mode = ? GROUP BY sleeve",
            ).bind(liveTrading(env) ? "live" : "paper").all()
          ).results,
          lastTick: settings.last_tick ?? null,
          settings,
          events: events.results.map((e) => ({ ...e, group: groupOf(String(e.kind)) })),
          logFilters: LOG_FILTERS,
          trades: trades.results,
          headlines: headlines.results,
        });
      }

      if (pathname === "/api/pause" && request.method === "POST") {
        const body = (await request.json().catch(() => ({}))) as { paused?: unknown };
        if (typeof body.paused !== "boolean") return json({ error: "paused must be true or false" }, 400);
        await setSetting(env.DB, "paused", body.paused, "dashboard pause button");
        await notify(env, body.paused ? "paused" : "resumed", body.paused ? "Lunch Money paused from the dashboard." : "Lunch Money resumed from the dashboard.");
        return json({ paused: body.paused });
      }

      // Limits and switches, edited from the dashboard. Every change is validated and written to the history.
      if (pathname === "/api/settings" && request.method === "POST") {
        const body = (await request.json().catch(() => ({}))) as { changes?: Record<string, unknown> };
        const result = await applyChanges(env.DB, body.changes ?? {}, "the dashboard");
        if (result.errors.length) return json({ error: result.errors.join(". ") }, 400);
        await notify(env, "settings_changed", `Settings changed from the dashboard: ${result.applied.map((k) => `${EDITABLE[k].label} = ${fmtSetting(k, body.changes?.[k])}`).join(", ")}.`);
        return json({ applied: result.applied });
      }

      // Sell one open position by hand. The engine sends the order on its next pass.
      const close = pathname.match(/^\/api\/trades\/(\d+)\/close$/);
      if (close && request.method === "POST") {
        const result = await requestClose(env.DB, liveTrading(env) ? "live" : "paper", Number(close[1]));
        if (!result.ok) return json({ error: result.reason }, 400);
        await logEvent(env.DB, "info", "close_requested", { text: `Sell ${result.symbol} requested from the dashboard.` });
        return json({ ok: true, symbol: result.symbol });
      }

      // A tripped kill switch stays tripped until a human resets it here.
      if (pathname === "/api/kill-switch/reset" && request.method === "POST") {
        const settings = await getSettings(env.DB);
        const start = Number(settings.starting_capital_cents ?? 250_000);
        const equity = start + (await realizedPnlCents(env));
        await setSetting(env.DB, "kill_switch_tripped", false, "reset by a human");
        await setStatus(env.DB, "peak_equity_cents", equity); // measure the next drawdown from here
        await setSetting(env.DB, "paused", true, "left paused after a kill switch reset");
        await notify(env, "kill_switch_reset", "Kill switch reset. The bot is still paused: press Resume when ready.", "warn");
        return json({ killSwitchTripped: false, paused: true });
      }

      // The intraday backtest runs one stock per request, so no single request takes minutes.
      // The page calls these in turn, then asks for the summary. Local dev only.
      if (pathname.startsWith("/api/backtest/intraday")) {
        if (!["localhost", "127.0.0.1"].includes(url.hostname)) {
          return json({ error: "The backtest only runs on a local dev server." }, 404);
        }
        if (pathname === "/api/backtest/intraday/summary" && request.method === "POST") {
          const body = (await request.json()) as { parts: SymbolResult[]; feed?: string };
          return json(intradayReport(body.parts ?? [], body.feed ?? "sip"));
        }
        if (pathname === "/api/backtest/intraday" && request.method === "GET") {
          const symbol = url.searchParams.get("symbol");
          if (!symbol) return json({ symbols: INTRADAY.symbols, start: INTRADAY.start, splitDate: INTRADAY.splitDate });
          if (!(INTRADAY.symbols as readonly string[]).includes(symbol)) return json({ error: "unknown symbol" }, 400);
          const client = alpacaClient(env);
          const end = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
          const timeframe = `${INTRADAY.barMinutes}Min`;
          let feed = "sip";
          let bars;
          try {
            bars = await client.intradayBars(symbol, timeframe, INTRADAY.start, end, "sip");
          } catch (err) {
            if (!(err instanceof AlpacaError) || ![403, 422].includes(err.status)) throw err;
            feed = "iex";
            bars = await client.intradayBars(symbol, timeframe, INTRADAY.start, end, "iex");
          }
          return json({ ...runSymbol(symbol, bars), feed, bars: bars.length });
        }
        return json({ error: "not found" }, 404);
      }

      // The backtest. Local dev only: it is far too heavy for the free plan's CPU limit.
      if (pathname === "/api/backtest" && request.method === "GET") {
        if (!["localhost", "127.0.0.1"].includes(url.hostname)) {
          return json({ error: "The backtest only runs on a local dev server." }, 404);
        }
        const client = alpacaClient(env);
        const rules = url.searchParams.get("rules") ?? "v3";
        const symbols: string[] =
          rules === "v1" ? [...UNIVERSE, RULE_PARAMS.driverSymbol]
          : rules === "v2" ? [...UNIVERSE, RULES_V2.marketSymbol]
          : rules === "v4" ? [...WATCHED, RULES_V2.marketSymbol]
          : rules === "v5" ? [...new Set([...CANDLE_RULES.symbols, RULES_V2.marketSymbol])]
          : [...new Set([...STOCKS, ...MORE_ETFS, RULES_V2.marketSymbol])];
        const start = url.searchParams.get("start") ?? "2016-01-01";
        const end = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);

        // Ask for a few symbols at a time so no single response is huge.
        const load = async (feed: "sip" | "iex") => {
          const all: Record<string, Bar[]> = {};
          for (let k = 0; k < symbols.length; k += 12) Object.assign(all, await client.dailyBars(symbols.slice(k, k + 12), start, end, feed));
          return all;
        };
        let feed: "sip" | "iex" = "sip";
        let bars: Record<string, Bar[]>;
        try {
          bars = await load("sip");
        } catch (err) {
          // Some plans can't read the all-exchange feed; fall back to the single-exchange one and say so.
          if (!(err instanceof AlpacaError) || ![403, 422].includes(err.status)) throw err;
          feed = "iex";
          bars = await load("iex");
        }
        const o = { ...DEFAULT_REPORT, feed };
        return json(rules === "v1" ? buildReport(bars, o) : rules === "v2" ? buildReportV2(bars, o) : rules === "v4" ? buildReportV4(bars, o) : rules === "v5" ? buildReportV5(bars, o) : buildReportV3(bars, o));
      }

      return json({ error: "not found" }, 404);
    } catch (err) {
      return json({ error: err instanceof Error ? err.message : String(err) }, 500);
    }
  },

  /**
   * Runs every minute.
   * - Always: records a heartbeat, so the dashboard can show the job is alive.
   * - Only when BOT_ENABLED is "true": the kill switch check, the trading engine, and the news poll.
   * Pause and the kill switch stop NEW trades. Open positions keep their exits either way,
   * because a stop-loss that switches off when you pause is worse than no pause at all.
   * Rule for everything in here: if anything fails, do nothing and say so. Never trade on an error.
   */
  async scheduled(controller: ScheduledController, env: Env): Promise<void> {
    const now = new Date(controller.scheduledTime);
    try {
      await setStatus(env.DB, "last_tick", now.toISOString());
    } catch {
      return;
    }
    if (!botEnabled(env)) return; // master switch off: heartbeat only

    const say = (kind: string, text: string, level: "info" | "warn" | "error" = "info", buttons?: { text: string; data: string }[][]) =>
      notify(env, kind, text, level, fetch, buttons);

    try {
      const settings = await getSettings(env.DB);

      // The bot keeps score against its own book, not the broker balance (paper accounts start at $100,000).
      const start = Number(settings.starting_capital_cents ?? 250_000);
      const equity = start + (await realizedPnlCents(env));

      if (settings.kill_switch_tripped !== true && settings.paused !== true) {
        const peak = Math.max(Number(settings.peak_equity_cents ?? start), equity);
        if (peak !== Number(settings.peak_equity_cents)) await setStatus(env.DB, "peak_equity_cents", peak);

        const limit = Number(settings.kill_switch_drawdown_cents ?? 30_000);
        if (killSwitchShouldTrip(equity, peak, limit)) {
          await setSetting(env.DB, "kill_switch_tripped", true, `book ${dollars(equity)} is ${dollars(peak - equity)} below its peak`);
          settings.kill_switch_tripped = true;
          await say(
            "kill_switch_tripped",
            `KILL SWITCH. Lunch Money's book is ${dollars(equity)}, which is ${dollars(peak - equity)} below its peak of ${dollars(peak)}. No new trades until you reset it. Open positions still exit by their rules.`,
            "error",
            [[{ text: "Reset kill switch", data: "reset_kill" }]],
          );
        }
      }

      // No broker keys means nothing to trade with. Say so once a day instead of failing every minute.
      if (!env.ALPACA_KEY_ID || !env.ALPACA_SECRET_KEY) {
        await notifyThrottled(env, "keys_missing", "Lunch Money is switched on but has no Alpaca keys, so it is not trading.", 24 * 60, "warn");
        return;
      }
      const client = alpacaClient(env);
      const ctx = { db: env.DB, broker: client, now, mode: liveTrading(env) ? ("live" as const) : ("paper" as const), enabled: true, settings, bookEquityCents: equity, notify: say };
      const entriesOpen = await runTrading(ctx);

      // Claude's daily call. Its own try: a failure here must never touch rule C.
      if (entriesOpen) {
        try {
          await runDailyCall({ ...ctx, anthropicKey: env.ANTHROPIC_API_KEY, finnhubKey: env.FINNHUB_API_KEY });
          // Later in the day: another look when a headline lands or a stock moves suddenly. Capped per day.
          await runMidday({ ...ctx, anthropicKey: env.ANTHROPIC_API_KEY, finnhubKey: env.FINNHUB_API_KEY });
        } catch (err) {
          await notifyThrottled(env, "call_failed", `The daily call hit an error: ${err instanceof Error ? err.message : String(err)}. The price rules are not affected.`, 6 * 60, "warn").catch(() => {});
        }
      }

      // Telegram as a remote control: commands and button taps since the last pass.
      if (env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID) {
        try {
          await pollTelegram({ ...ctx, chatId: env.TELEGRAM_CHAT_ID, entriesOpen, tg: telegramClient(env) });
        } catch (err) {
          await notifyThrottled(env, "telegram_control_failed", `Telegram buttons hit an error: ${err instanceof Error ? err.message : String(err)}. Alerts still work.`, 6 * 60, "warn").catch(() => {});
        }
      }

      // The calendar, once a day from 6 AM Eastern. Each source is optional.
      const et = eastern(now.getTime());
      if (settings.calendar_refreshed !== et.date && et.minutes >= 360) {
        try {
          await refreshCalendar(env, et.date);
        } catch (err) {
          await notifyThrottled(env, "calendar_failed", `Calendar refresh failed: ${err instanceof Error ? err.message : String(err)}. Trading is not affected.`, 12 * 60, "warn").catch(() => {});
        }
        await setStatus(env.DB, "calendar_refreshed", et.date).catch(() => {});
      }

      // Number feeds (yields, VIX, crude, the dollar, credit): one series a minute, twice a day.
      // 6 AM catches yesterday's closes; 9 AM catches anything FRED posted late.
      if (env.FRED_API_KEY && et.minutes >= 360) {
        const round = `${et.date}:${et.minutes >= 540 ? "b" : "a"}`;
        const prog = (settings.drivers_refresh ?? {}) as { round?: string; next?: number };
        const next = prog.round === round ? (prog.next ?? 0) : 0;
        if (next < SERIES.length) {
          try {
            await saveReadings(env.DB, await fetchSeries(env.FRED_API_KEY, SERIES[next].id));
          } catch (err) {
            await logEvent(env.DB, "warn", "driver_failed", { text: `${SERIES[next].label}: ${err instanceof Error ? err.message : String(err)}` }).catch(() => {});
          }
          await setStatus(env.DB, "drivers_refresh", { round, next: next + 1 }).catch(() => {});
        }
      }

      // Reddit chatter from ApeWisdom, once an hour on weekdays from 6 AM to 6 PM Eastern.
      if (now.getUTCMinutes() === 7 && et.minutes >= 360 && et.minutes <= 1080) {
        try {
          await setStatus(env.DB, "social", { at: now.toISOString(), items: await fetchBuzz() } satisfies SocialSnapshot);
        } catch (err) {
          await notifyThrottled(env, "social_failed", `Reddit chatter (ApeWisdom) failed: ${err instanceof Error ? err.message : String(err)}. Trading is not affected.`, 24 * 60, "warn").catch(() => {});
        }
      }

      // Short interest from FINRA, once a day from 6:30 AM Eastern. FINRA publishes twice a month.
      if (settings.short_interest_refreshed !== et.date && et.minutes >= 390) {
        try {
          const creds = env.FINRA_CLIENT_ID && env.FINRA_CLIENT_SECRET ? { id: env.FINRA_CLIENT_ID, secret: env.FINRA_CLIENT_SECRET } : undefined;
          await saveShortInterest(env.DB, await fetchShortInterest([...new Set([...WATCHED, ...CANDLE_RULES.symbols])], et.date, fetch, creds), now.toISOString());
        } catch (err) {
          await notifyThrottled(env, "short_interest_failed", `Short interest (FINRA) failed: ${err instanceof Error ? err.message : String(err)}. Shorts still trade; the crowded-short check is skipped.`, 24 * 60, "warn").catch(() => {});
        }
        await setStatus(env.DB, "short_interest_refreshed", et.date).catch(() => {});
      }

      // News runs in its own try: a news failure must never look like a trading failure, or stop one.
      if (now.getUTCMinutes() % NEWS.everyMinutes === 0) {
        try {
          await pollNews({ db: env.DB, now, settings, fetchNews: (symbols, n, opts) => client.news(symbols, n, opts), notify: say });
        } catch (err) {
          await notifyThrottled(env, "news_failed", `News poll failed: ${err instanceof Error ? err.message : String(err)}. Trading is not affected.`, 6 * 60, "warn").catch(() => {});
        }
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await notifyThrottled(env, "tick_failed", `Lunch Money's scheduled job failed: ${message}. Nothing was traded on this pass.`, 60, "error").catch(() => {});
    }
  },
} satisfies ExportedHandler<Env>;

/** True when a request comes from this site's own pages (or from a tool with no browser origin, like curl). */
function sameOrigin(request: Request, url: URL): boolean {
  const origin = request.headers.get("origin");
  return origin === null || origin === url.origin;
}

function fmtSetting(key: string, value: unknown): string {
  if (typeof value === "boolean") return value ? "on" : "off";
  return key.endsWith("_cents") ? `$${(Number(value) / 100).toFixed(0)}` : String(value);
}

/** Pulls the next ten days of earnings dates and economic releases. A source with no key is skipped. */
async function refreshCalendar(env: Env, today: string): Promise<void> {
  const to = new Date(Date.parse(`${today}T12:00:00Z`) + 10 * 86_400_000).toISOString().slice(0, 10);
  const rows: CalendarRow[] = [];
  const problems: string[] = [];
  if (env.FINNHUB_API_KEY) rows.push(...(await fetchEarnings(env.FINNHUB_API_KEY, today, to).catch((e: Error) => (problems.push(e.message), []))));
  if (env.FRED_API_KEY) rows.push(...(await fetchEconomic(env.FRED_API_KEY, today, to).catch((e: Error) => (problems.push(e.message), []))));
  // Fed days come from the published schedule kept in the repo. Say so when that list has run out.
  rows.push(...fedDays(today, to));
  if (to > FED_DAYS_END) problems.push("the list of Fed meeting days (config/fomc.json) has run out and needs next year's dates");
  await saveCalendar(env.DB, rows);
  // The daily call reads this, so it never mistakes "no source" for "nothing scheduled".
  await setStatus(env.DB, "calendar_sources", { date: today, earnings: Boolean(env.FINNHUB_API_KEY) && problems.length === 0, economic: Boolean(env.FRED_API_KEY) && problems.length === 0 });
  await logEvent(env.DB, problems.length ? "warn" : "info", "calendar_refreshed", {
    text: `Calendar: ${rows.length} items for the next 10 days.${!env.FINNHUB_API_KEY ? " No Finnhub key, so no earnings dates." : ""}${!env.FRED_API_KEY ? " No FRED key, so no economic releases." : ""}${problems.length ? ` Problems: ${problems.join("; ")}` : ""}`,
  });
}

/** Profit and loss of the bot's own closed trades, in the current mode. Shadow trades don't count. */
async function realizedPnlCents(env: Env): Promise<number> {
  const row = await env.DB.prepare(
    "SELECT COALESCE(SUM(pnl_cents), 0) AS pnl FROM trades WHERE shadow = 0 AND mode = ? AND closed_at IS NOT NULL",
  )
    .bind(liveTrading(env) ? "live" : "paper")
    .first<{ pnl: number }>();
  return row?.pnl ?? 0;
}
