// Telegram client: alerts now, approve/reject buttons later.
// The bot token is part of every Telegram URL, so errors never include the URL.

export interface TelegramEnv {
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_CHAT_ID?: string;
}

interface TgResponse<T> {
  ok: boolean;
  result?: T;
  description?: string;
  error_code?: number;
}

interface TgChat {
  id: number;
  type: string;
  first_name?: string;
  username?: string;
  title?: string;
}

export interface TgUpdate {
  update_id: number;
  message?: { chat: TgChat; text?: string };
  callback_query?: { id: string; data?: string; from: { id: number }; message?: { chat: TgChat } };
}

export class TelegramError extends Error {
  constructor(method: string, code: number | undefined, description: string | undefined) {
    super(`Telegram ${method} failed${code ? ` (${code})` : ""}${description ? `: ${description}` : ""}`);
  }
}

export function telegramClient(env: TelegramEnv, fetchFn: typeof fetch = fetch) {
  if (!env.TELEGRAM_BOT_TOKEN) {
    throw new Error("Telegram bot token is missing. Add TELEGRAM_BOT_TOKEN to .dev.vars.");
  }
  const base = `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}`;

  async function call<T>(method: string, body?: unknown): Promise<T> {
    let data: TgResponse<T>;
    try {
      const res = await fetchFn(`${base}/${method}`, {
        method: body ? "POST" : "GET",
        headers: body ? { "content-type": "application/json" } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
      data = (await res.json()) as TgResponse<T>;
    } catch {
      throw new TelegramError(method, undefined, "network or parse error");
    }
    if (!data.ok || data.result === undefined) throw new TelegramError(method, data.error_code, data.description);
    return data.result;
  }

  return {
    me: () => call<{ id: number; username: string; first_name: string }>("getMe"),

    /** Chats that have messaged the bot recently. Used once, to find your chat ID. */
    async recentChats(): Promise<TgChat[]> {
      const updates = await call<{ message?: { chat: TgChat } }[]>("getUpdates");
      const seen = new Map<number, TgChat>();
      for (const u of updates) if (u.message?.chat) seen.set(u.message.chat.id, u.message.chat);
      return [...seen.values()];
    },

    /** `buttons` adds tappable buttons under the message: one row per inner list. */
    send(text: string, chatId = env.TELEGRAM_CHAT_ID, buttons?: { text: string; data: string }[][]) {
      if (!chatId) throw new Error("Telegram chat ID is missing. Add TELEGRAM_CHAT_ID to .dev.vars.");
      const reply_markup = buttons?.length ? { inline_keyboard: buttons.map((row) => row.map((b) => ({ text: b.text, callback_data: b.data }))) } : undefined;
      return call<{ message_id: number }>("sendMessage", { chat_id: chatId, text, reply_markup });
    },

    /**
     * Messages and button taps since `offset`. The bot asks Telegram for these (it never accepts
     * incoming calls), so nothing about the bot is reachable from the internet.
     */
    updates(offset?: number) {
      return call<TgUpdate[]>("getUpdates", { offset, timeout: 0, limit: 20, allowed_updates: ["message", "callback_query"] });
    },

    /** Tells Telegram a button tap was handled, so the button stops showing a spinner. */
    answer(callbackId: string, text?: string) {
      return call<boolean>("answerCallbackQuery", { callback_query_id: callbackId, text });
    },
  };
}

/**
 * Walks the setup: is the token valid, do we know the chat ID, can we send?
 * Returns the next step in plain words. Never returns the token.
 */
export async function checkTelegram(env: TelegramEnv, fetchFn: typeof fetch = fetch) {
  let client: ReturnType<typeof telegramClient>;
  try {
    client = telegramClient(env, fetchFn);
  } catch (err) {
    return { ok: false, step: "token", next: (err as Error).message };
  }

  let bot: { username: string };
  try {
    bot = await client.me();
  } catch (err) {
    return { ok: false, step: "token", next: "The token was rejected. Copy it again from @BotFather.", error: (err as Error).message };
  }

  if (!env.TELEGRAM_CHAT_ID) {
    const chats = await client.recentChats().catch(() => []);
    const privateChats = chats.filter((c) => c.type === "private");
    if (privateChats.length === 0) {
      return { ok: false, step: "chat_id", bot: `@${bot.username}`, next: `Open Telegram, send any message to @${bot.username}, then reload this page.` };
    }
    return {
      ok: false,
      step: "chat_id",
      bot: `@${bot.username}`,
      chats: privateChats.map((c) => ({ chatId: c.id, name: c.first_name ?? c.username ?? "unknown" })),
      next: "Put your chatId in .dev.vars as TELEGRAM_CHAT_ID, restart npm run dev, then reload this page.",
    };
  }

  try {
    await client.send("Lunch Money is connected. Alerts will show up here.");
  } catch (err) {
    return { ok: false, step: "send", bot: `@${bot.username}`, next: "Sending failed. Check that TELEGRAM_CHAT_ID is your own chat ID and that you have messaged the bot.", error: (err as Error).message };
  }
  return { ok: true, step: "done", bot: `@${bot.username}`, next: "Check Telegram: a test message just arrived." };
}
