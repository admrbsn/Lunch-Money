import { describe, expect, it } from "vitest";
import { checkTelegram, telegramClient } from "../src/lib/telegram";

const TOKEN = "123456:test-token";

function fake(opts: { tokenOk?: boolean; updates?: unknown[]; sendOk?: boolean } = {}) {
  const { tokenOk = true, updates = [], sendOk = true } = opts;
  const calls: { url: string; body?: string }[] = [];
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, body: init?.body as string | undefined });
    const method = url.split("/").pop();
    const reply = (body: unknown) => new Response(JSON.stringify(body));
    if (method === "getMe") return tokenOk ? reply({ ok: true, result: { id: 1, username: "lunch_money_bot", first_name: "Lunch Money" } }) : reply({ ok: false, error_code: 401, description: "Unauthorized" });
    if (method === "getUpdates") return reply({ ok: true, result: updates });
    if (method === "sendMessage") return sendOk ? reply({ ok: true, result: { message_id: 7 } }) : reply({ ok: false, error_code: 400, description: "Bad Request: chat not found" });
    return reply({ ok: false });
  }) as typeof fetch;
  return { fetchFn, calls };
}

describe("telegram", () => {
  it("asks for the token first", async () => {
    expect(await checkTelegram({})).toMatchObject({ ok: false, step: "token" });
  });

  it("flags a rejected token without echoing it", async () => {
    const r = await checkTelegram({ TELEGRAM_BOT_TOKEN: TOKEN }, fake({ tokenOk: false }).fetchFn);
    expect(r).toMatchObject({ ok: false, step: "token" });
    expect(JSON.stringify(r)).not.toContain(TOKEN);
  });

  it("asks you to message the bot when it has heard from nobody", async () => {
    const r = await checkTelegram({ TELEGRAM_BOT_TOKEN: TOKEN }, fake().fetchFn);
    expect(r).toMatchObject({ ok: false, step: "chat_id", bot: "@lunch_money_bot" });
    expect(r.next).toMatch(/send any message to @lunch_money_bot/);
  });

  it("finds your chat ID once you have messaged it", async () => {
    const updates = [
      { message: { chat: { id: 4242, type: "private", first_name: "Adam" } } },
      { message: { chat: { id: 4242, type: "private", first_name: "Adam" } } },
      { message: { chat: { id: -99, type: "group", title: "Some group" } } },
    ];
    const r = await checkTelegram({ TELEGRAM_BOT_TOKEN: TOKEN }, fake({ updates }).fetchFn);
    expect(r.chats).toEqual([{ chatId: 4242, name: "Adam" }]);
  });

  it("sends one test message when everything is set", async () => {
    const { fetchFn, calls } = fake();
    const r = await checkTelegram({ TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_CHAT_ID: "4242" }, fetchFn);
    expect(r).toMatchObject({ ok: true, step: "done" });
    const sends = calls.filter((c) => c.url.endsWith("/sendMessage"));
    expect(sends).toHaveLength(1);
    expect(JSON.parse(sends[0].body!)).toMatchObject({ chat_id: "4242" });
  });

  it("explains a failed send", async () => {
    const r = await checkTelegram({ TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_CHAT_ID: "1" }, fake({ sendOk: false }).fetchFn);
    expect(r).toMatchObject({ ok: false, step: "send" });
    expect(JSON.stringify(r)).not.toContain(TOKEN);
  });

  it("refuses to send without a chat ID", () => {
    expect(() => telegramClient({ TELEGRAM_BOT_TOKEN: TOKEN }, fake().fetchFn).send("hi")).toThrow(/chat ID is missing/);
  });
});
