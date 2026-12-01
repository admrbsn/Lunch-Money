import { checkAlpaca } from "./lib/alpaca";
import { getSettings, logEvent, setSetting } from "./lib/db";
import { stageFor } from "./lib/ramp";
import { checkTelegram } from "./lib/telegram";

// DB, ASSETS and MODE are typed from wrangler.jsonc (run `npm run types`).
// Secrets come from .dev.vars locally and stay optional until each integration is built.
export interface Env extends Cloudflare.Env {
  ALPACA_KEY_ID?: string;
  ALPACA_SECRET_KEY?: string;
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_CHAT_ID?: string;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

export default {
  /** The dashboard's API. Static files in /dashboard are served before this runs. */
  async fetch(request: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(request.url);

    try {
      if (pathname === "/api/health") return json({ ok: true, mode: env.MODE });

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

      if (pathname === "/api/state" && request.method === "GET") {
        const settings = await getSettings(env.DB);
        const events = await env.DB.prepare(
          "SELECT level, kind, detail, created_at FROM events ORDER BY id DESC LIMIT 20",
        ).all();
        return json({
          mode: env.MODE,
          paused: settings.paused === true,
          rampStage: settings.ramp_stage,
          stage: stageFor(Number(settings.ramp_stage)),
          lastTick: settings.last_tick ?? null,
          settings,
          events: events.results,
        });
      }

      if (pathname === "/api/pause" && request.method === "POST") {
        const body = (await request.json().catch(() => ({}))) as { paused?: unknown };
        if (typeof body.paused !== "boolean") return json({ error: "paused must be true or false" }, 400);
        await setSetting(env.DB, "paused", body.paused, "dashboard pause button");
        await logEvent(env.DB, "info", body.paused ? "paused" : "resumed");
        return json({ paused: body.paused });
      }

      return json({ error: "not found" }, 404);
    } catch (err) {
      return json({ error: err instanceof Error ? err.message : String(err) }, 500);
    }
  },

  /**
   * Runs every minute. For now it only records a heartbeat and respects the pause switch.
   * Guardrails, the daily decision, and the news poll get added here in later phases.
   * Rule for everything added here: if anything fails, do nothing and log it. Never trade on an error.
   */
  async scheduled(controller: ScheduledController, env: Env): Promise<void> {
    try {
      const settings = await getSettings(env.DB);
      const at = new Date(controller.scheduledTime).toISOString();
      // The heartbeat is a status value, not a settings change, so it skips config_history.
      await env.DB.prepare(
        "INSERT INTO settings (key, value, updated_at) VALUES ('last_tick', ?1, datetime('now')) " +
          "ON CONFLICT(key) DO UPDATE SET value = ?1, updated_at = datetime('now')",
      )
        .bind(JSON.stringify(at))
        .run();

      if (settings.paused === true) return;

      // TODO phase 1: Alpaca client (account, positions), Telegram alerts.
      // TODO phase 2: guardrails (stops, loss limits, kill switch) on every tick.
      // TODO phase 4: once-a-day decision after the close; news poll every few minutes.
    } catch (err) {
      await logEvent(env.DB, "error", "tick_failed", err instanceof Error ? err.message : String(err)).catch(() => {});
    }
  },
} satisfies ExportedHandler<Env>;
