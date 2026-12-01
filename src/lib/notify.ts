import { logEvent } from "./db";
import { telegramClient, type TelegramEnv } from "./telegram";

/**
 * Tells the human something happened: logs it, and sends it to Telegram when configured.
 * Never throws. A failed alert must not break the job that raised it.
 */
export async function notify(
  env: TelegramEnv & { DB: D1Database },
  kind: string,
  text: string,
  level: "info" | "warn" | "error" = "info",
  fetchFn: typeof fetch = fetch,
  buttons?: { text: string; data: string }[][],
): Promise<boolean> {
  let sent = false;
  try {
    if (env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID) {
      await telegramClient(env, fetchFn).send(text, env.TELEGRAM_CHAT_ID, buttons);
      sent = true;
    }
  } catch {
    sent = false;
  }
  await logEvent(env.DB, level, kind, { text, sent }).catch(() => {});
  return sent;
}

/**
 * Like notify, but at most once per `minutes` for the same kind.
 * Stops a job that fails every minute from sending 60 alerts an hour.
 */
export async function notifyThrottled(
  env: TelegramEnv & { DB: D1Database },
  kind: string,
  text: string,
  minutes: number,
  level: "info" | "warn" | "error" = "warn",
  fetchFn: typeof fetch = fetch,
): Promise<boolean> {
  const recent = await env.DB.prepare(
    "SELECT 1 FROM events WHERE kind = ? AND created_at > datetime('now', ?) LIMIT 1",
  )
    .bind(kind, `-${minutes} minutes`)
    .first()
    .catch(() => null);
  if (recent) return false;
  return notify(env, kind, text, level, fetchFn);
}
