// Alpaca client. Read-only for now: account, market clock, positions, news.
// Order placement is deliberately not here yet; it arrives with the guardrails.

export interface AlpacaEnv {
  MODE: string;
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

/** Only an explicit MODE of "live" reaches the real-money API. Anything else is paper. */
export function tradingBase(mode: string): string {
  return mode === "live" ? LIVE : PAPER;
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
  const base = tradingBase(env.MODE);

  async function get<T>(url: string, what: string): Promise<T> {
    const res = await fetchFn(url, { headers });
    // Errors carry the status only, never the response body or the keys.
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
    endpoint: tradingBase(env.MODE),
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
