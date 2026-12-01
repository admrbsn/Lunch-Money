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
  it("uses the paper API unless both live locks are set", () => {
    const paper = "https://paper-api.alpaca.markets";
    expect(tradingBase({ MODE: "paper" })).toBe(paper);
    expect(tradingBase({})).toBe(paper);
    expect(tradingBase({ MODE: "live" })).toBe(paper);
    expect(tradingBase({ MODE: "live", ALLOW_LIVE: "false" })).toBe(paper);
    expect(tradingBase({ MODE: "paper", ALLOW_LIVE: "true" })).toBe(paper);
    expect(tradingBase({ MODE: "LIVE", ALLOW_LIVE: "true" })).toBe(paper);
    expect(tradingBase({ MODE: "live", ALLOW_LIVE: "true" })).toBe("https://api.alpaca.markets");
  });

  it("pages through daily bars and trims the date", async () => {
    const pages = [
      { bars: { JETS: [{ t: "2026-01-02T05:00:00Z", o: 1, h: 2, l: 0.5, c: 1.5 }] }, next_page_token: "p2" },
      { bars: { JETS: [{ t: "2026-01-05T05:00:00Z", o: 2, h: 3, l: 1.5, c: 2.5 }], XLE: [{ t: "2026-01-05T05:00:00Z", o: 9, h: 9, l: 9, c: 9 }] }, next_page_token: null },
    ];
    const urls: string[] = [];
    const fetchFn = (async (input: RequestInfo | URL) => { urls.push(String(input)); return new Response(JSON.stringify(pages[urls.length - 1])); }) as typeof fetch;
    const bars = await alpacaClient({ MODE: "paper", ...keys }, fetchFn).dailyBars(["JETS", "XLE"], "2026-01-01", "2026-01-31");
    expect(bars.JETS.map((b) => b.t)).toEqual(["2026-01-02", "2026-01-05"]);
    expect(bars.XLE).toHaveLength(1);
    expect(urls[0]).toContain("adjustment=all");
    expect(urls[1]).toContain("page_token=p2");
  });

  it("places limit day orders on the paper endpoint with our own order ID", async () => {
    const calls: { url: string; body: any }[] = [];
    const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), body: JSON.parse(init!.body as string) });
      return new Response(JSON.stringify({ id: "o1", client_order_id: "lm-1", status: "accepted", symbol: "JETS", qty: "4", filled_qty: "0", filled_avg_price: null }));
    }) as typeof fetch;
    const client = alpacaClient({ MODE: "paper", ...keys }, fetchFn);
    await client.placeOrder({ symbol: "JETS", qty: 4, side: "buy", limitPrice: 25.051, clientOrderId: "lm-1" });
    expect(calls[0].url).toBe("https://paper-api.alpaca.markets/v2/orders");
    expect(calls[0].body).toEqual({ symbol: "JETS", qty: "4", side: "buy", type: "limit", time_in_force: "day", limit_price: "25.05", client_order_id: "lm-1" });
    expect(() => client.placeOrder({ symbol: "JETS", qty: 0, side: "buy", limitPrice: 25, clientOrderId: "x" })).toThrow(/positive quantity/);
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
