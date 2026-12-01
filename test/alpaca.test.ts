import { describe, expect, it } from "vitest";
import { alpacaClient, checkAlpaca, tradingBase } from "../src/lib/alpaca";

const keys = { ALPACA_KEY_ID: "test-key-id", ALPACA_SECRET_KEY: "test-secret" };

/** A fake Alpaca that records what was asked of it. */
function fake(overrides: Record<string, { status: number; body?: unknown }> = {}) {
  const calls: { url: string; headers: Record<string, string> }[] = [];
  const bodies: Record<string, unknown> = {
    "/v2/account": { status: "ACTIVE", equity: "100000", cash: "100000", buying_power: "200000", multiplier: "2", shorting_enabled: true, trading_blocked: false },
    "/v2/clock": { is_open: false, next_open: "2026-12-01T14:30:00Z", next_close: "2026-12-01T21:00:00Z" },
    "/v2/positions": [],
    "/v1beta1/news": { news: [{ id: 1, headline: "OPEC+ holds output steady", source: "benzinga", url: "https://example.com/1", symbols: ["XLE"], created_at: "2026-12-01T12:00:00Z" }] },
  };
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, headers: init?.headers as Record<string, string> });
    const path = new URL(url).pathname;
    const o = overrides[path];
    if (o) return new Response(JSON.stringify(o.body ?? {}), { status: o.status });
    return new Response(JSON.stringify(bodies[path]), { status: 200 });
  }) as typeof fetch;
  return { fetchFn, calls };
}

describe("alpaca client", () => {
  it("uses the paper API unless mode is exactly live", () => {
    expect(tradingBase("paper")).toBe("https://paper-api.alpaca.markets");
    expect(tradingBase("")).toBe("https://paper-api.alpaca.markets");
    expect(tradingBase("LIVE")).toBe("https://paper-api.alpaca.markets");
    expect(tradingBase("live")).toBe("https://api.alpaca.markets");
  });

  it("refuses to start without keys", () => {
    expect(() => alpacaClient({ MODE: "paper" })).toThrow(/keys are missing/);
  });

  it("sends the keys as headers to the paper endpoint", async () => {
    const { fetchFn, calls } = fake();
    await alpacaClient({ MODE: "paper", ...keys }, fetchFn).account();
    expect(calls[0].url).toBe("https://paper-api.alpaca.markets/v2/account");
    expect(calls[0].headers["APCA-API-KEY-ID"]).toBe("test-key-id");
    expect(calls[0].headers["APCA-API-SECRET-KEY"]).toBe("test-secret");
  });

  it("asks the data API for news by symbol", async () => {
    const { fetchFn, calls } = fake();
    const news = await alpacaClient({ MODE: "paper", ...keys }, fetchFn).news(["JETS", "XLE"], 3);
    expect(calls[0].url).toBe("https://data.alpaca.markets/v1beta1/news?symbols=JETS%2CXLE&limit=3");
    expect(news[0].headline).toBe("OPEC+ holds output steady");
  });

  it("reports failures by status, without leaking keys or bodies", async () => {
    const { fetchFn } = fake({ "/v2/account": { status: 401, body: { message: "secret detail" } } });
    const err = await alpacaClient({ MODE: "paper", ...keys }, fetchFn).account().catch((e) => e);
    expect(err.message).toBe("Alpaca account failed with HTTP 401");
    expect(err.message).not.toContain("test-secret");
  });
});

describe("checkAlpaca", () => {
  it("passes when account, clock and news all answer", async () => {
    const { fetchFn } = fake();
    const r = await checkAlpaca({ MODE: "paper", ...keys }, fetchFn);
    expect(r.ok).toBe(true);
    expect(r.account).toMatchObject({ ok: true, status: "ACTIVE", shortingEnabled: true });
    expect(r.news).toMatchObject({ ok: true, headlines: 1 });
    expect(JSON.stringify(r)).not.toContain("test-secret");
    expect(JSON.stringify(r)).not.toContain("test-key-id");
  });

  it("says which part failed", async () => {
    const { fetchFn } = fake({ "/v1beta1/news": { status: 403 } });
    const r = await checkAlpaca({ MODE: "paper", ...keys }, fetchFn);
    expect(r.ok).toBe(false);
    expect(r.account).toMatchObject({ ok: true });
    expect(r.news).toEqual({ ok: false, error: "Alpaca news failed with HTTP 403" });
  });

  it("explains missing keys", async () => {
    const r = await checkAlpaca({ MODE: "paper" });
    expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/keys are missing/) });
  });
});
