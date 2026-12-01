// Alpaca client: account, market clock, positions, news, daily bars, and orders.
// Callers must run the guardrails (src/lib/guardrails.ts) before placing any order.

import { liveTrading } from "./switches";

export interface AlpacaEnv {
  MODE: string;
  ALLOW_LIVE?: string;
  ALPACA_KEY_ID?: string;
  ALPACA_SECRET_KEY?: string;
}

export interface AlpacaAccount {
  status: string;
  equity: string;
  cash: string;
  buying_power: string;
  multiplier: string;
  shorting_enabled: boolean;
  trading_blocked: boolean;
}

export interface AlpacaClock {
  is_open: boolean;
  next_open: string;
  next_close: string;
}

export interface AlpacaPosition {
  symbol: string;
  qty: string;
  side: string;
  avg_entry_price: string;
  market_value: string;
  unrealized_pl: string;
}

export interface AlpacaNewsItem {
  id: number;
  headline: string;
  source: string;
  url: string;
  symbols: string[];
  created_at: string;
}

const PAPER = "https://paper-api.alpaca.markets";
const LIVE = "https://api.alpaca.markets";
const DATA = "https://data.alpaca.markets";

/** Real money needs BOTH MODE="live" and ALLOW_LIVE="true". Anything else is paper. */
export function tradingBase(env: { MODE?: string; ALLOW_LIVE?: string }): string {
  return liveTrading(env) ? LIVE : PAPER;
}

export interface Bar {
  /** Trading day, YYYY-MM-DD. */
  t: string;
  o: number;
  h: number;
  l: number;
  c: number;
}

export interface IntradayBar {
  /** Bar start, UTC milliseconds. */
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

export interface OrderRequest {
  symbol: string;
  qty: number;
  side: "buy" | "sell";
  /** Limit orders only. Price in dollars. */
  limitPrice: number;
  /** Our own ID, so a retried request can never create a second order. */
  clientOrderId: string;
}

export interface AlpacaOrder {
  id: string;
  client_order_id: string;
  status: string;
  symbol: string;
  qty: string;
  filled_qty: string;
  filled_avg_price: string | null;
}

export class AlpacaError extends Error {
  constructor(
    public status: number,
    what: string,
  ) {
    super(`Alpaca ${what} failed with HTTP ${status}`);
  }
}

export function alpacaClient(env: AlpacaEnv, fetchFn: typeof fetch = fetch) {
  if (!env.ALPACA_KEY_ID || !env.ALPACA_SECRET_KEY) {
    throw new Error("Alpaca keys are missing. Add ALPACA_KEY_ID and ALPACA_SECRET_KEY to .dev.vars.");
  }
  const headers = {
    "APCA-API-KEY-ID": env.ALPACA_KEY_ID,
    "APCA-API-SECRET-KEY": env.ALPACA_SECRET_KEY,
    accept: "application/json",
  };
  const base = tradingBase(env);

  async function get<T>(url: string, what: string): Promise<T> {
    const res = await fetchFn(url, { headers });
    // Errors carry the status only, never the response body or the keys.
    if (!res.ok) throw new AlpacaError(res.status, what);
    return (await res.json()) as T;
  }

  async function post<T>(url: string, body: unknown, what: string): Promise<T> {
    const res = await fetchFn(url, { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(body) });
    if (!res.ok) throw new AlpacaError(res.status, what);
    return (await res.json()) as T;
  }

  return {
    account: () => get<AlpacaAccount>(`${base}/v2/account`, "account"),
    clock: () => get<AlpacaClock>(`${base}/v2/clock`, "clock"),
    positions: () => get<AlpacaPosition[]>(`${base}/v2/positions`, "positions"),
    async news(symbols: string[], limit = 10): Promise<AlpacaNewsItem[]> {
      const q = new URLSearchParams({ symbols: symbols.join(","), limit: String(limit) });
      const body = await get<{ news: AlpacaNewsItem[] }>(`${DATA}/v1beta1/news?${q}`, "news");
      return body.news ?? [];
    },

    /**
     * Daily bars, adjusted for splits and dividends, oldest first.
     * `feed` is "sip" (all exchanges, needs `end` at least 15 minutes old on the free plan) or "iex".
     */
    async dailyBars(symbols: string[], start: string, end: string, feed: "sip" | "iex" = "sip"): Promise<Record<string, Bar[]>> {
      const out: Record<string, Bar[]> = Object.fromEntries(symbols.map((s) => [s, []]));
      let pageToken: string | null = null;
      for (let page = 0; page < 40; page++) {
        const q = new URLSearchParams({ symbols: symbols.join(","), timeframe: "1Day", start, end, limit: "10000", adjustment: "all", feed, sort: "asc" });
        if (pageToken) q.set("page_token", pageToken);
        const body = await get<{ bars: Record<string, { t: string; o: number; h: number; l: number; c: number }[]> | null; next_page_token: string | null }>(
          `${DATA}/v2/stocks/bars?${q}`,
          "bars",
        );
        for (const [sym, rows] of Object.entries(body.bars ?? {})) {
          (out[sym] ??= []).push(...rows.map((r) => ({ t: r.t.slice(0, 10), o: r.o, h: r.h, l: r.l, c: r.c })));
        }
        pageToken = body.next_page_token;
        if (!pageToken) break;
      }
      return out;
    },

    /**
     * Intraday bars for one symbol, oldest first, including volume. Times are UTC milliseconds.
     * Waits and retries when Alpaca says we are asking too fast.
     */
    async intradayBars(symbol: string, timeframe: string, start: string, end: string, feed: "sip" | "iex" = "sip"): Promise<IntradayBar[]> {
      const out: IntradayBar[] = [];
      let pageToken: string | null = null;
      for (let page = 0; page < 400; page++) {
        const q = new URLSearchParams({ timeframe, start, end, limit: "10000", adjustment: "all", feed, sort: "asc" });
        if (pageToken) q.set("page_token", pageToken);
        let res: Response | null = null;
        for (let attempt = 0; attempt < 20; attempt++) {
          res = await fetchFn(`${DATA}/v2/stocks/${encodeURIComponent(symbol)}/bars?${q}`, { headers });
          if (res.status !== 429) break;
          await new Promise((r) => setTimeout(r, 3000));
        }
        if (!res || !res.ok) throw new AlpacaError(res?.status ?? 0, "intraday bars");
        const body = (await res.json()) as { bars: { t: string; o: number; h: number; l: number; c: number; v: number }[] | null; next_page_token: string | null };
        for (const r of body.bars ?? []) out.push({ t: Date.parse(r.t), o: r.o, h: r.h, l: r.l, c: r.c, v: r.v });
        pageToken = body.next_page_token;
        if (!pageToken) break;
      }
      return out;
    },

    /** Places a day limit order. Run the guardrails first; this function does not. */
    placeOrder(req: OrderRequest): Promise<AlpacaOrder> {
      if (!(req.qty > 0) || !(req.limitPrice > 0)) throw new Error("Order needs a positive quantity and limit price.");
      return post<AlpacaOrder>(
        `${base}/v2/orders`,
        {
          symbol: req.symbol,
          qty: String(req.qty),
          side: req.side,
          type: "limit",
          time_in_force: "day",
          limit_price: req.limitPrice.toFixed(2),
          client_order_id: req.clientOrderId,
        },
        "order",
      );
    },

    order: (id: string) => get<AlpacaOrder>(`${base}/v2/orders/${encodeURIComponent(id)}`, "order lookup"),
  };
}

/**
 * Checks that the keys work, without ever returning them.
 * Each part is tried separately so one failure doesn't hide the others.
 */
export async function checkAlpaca(env: AlpacaEnv, fetchFn: typeof fetch = fetch) {
  let client: ReturnType<typeof alpacaClient>;
  try {
    client = alpacaClient(env, fetchFn);
  } catch (err) {
    return { ok: false, mode: env.MODE, error: (err as Error).message };
  }
  const part = async <T>(fn: () => Promise<T>) => {
    try {
      return { ok: true as const, value: await fn() };
    } catch (err) {
      return { ok: false as const, error: (err as Error).message };
    }
  };

  const [account, clock, news] = await Promise.all([
    part(() => client.account()),
    part(() => client.clock()),
    part(() => client.news(["JETS", "XLE"], 3)),
  ]);

  return {
    ok: account.ok && clock.ok && news.ok,
    mode: env.MODE,
    endpoint: tradingBase(env),
    account: account.ok
      ? {
          ok: true,
          status: account.value.status,
          equity: account.value.equity,
          cash: account.value.cash,
          shortingEnabled: account.value.shorting_enabled,
          multiplier: account.value.multiplier,
          tradingBlocked: account.value.trading_blocked,
        }
      : account,
    clock: clock.ok ? { ok: true, marketOpen: clock.value.is_open, nextOpen: clock.value.next_open } : clock,
    news: news.ok ? { ok: true, headlines: news.value.length, sample: news.value[0]?.headline ?? null } : news,
  };
}
