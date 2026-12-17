// Reddit chatter, via ApeWisdom (Dec 16, 2026). Reddit closed its own API to new apps in 2025-2026;
// ApeWisdom counts ticker mentions on r/wallstreetbets, r/stocks and others, free and without a key.
// Used two ways: as context for Claude, and as a warning: a stock the crowd is piling into is a bad short.

const URL_ALL_STOCKS = "https://apewisdom.io/api/v1.0/filter/all-stocks";

export interface Buzz {
  ticker: string;
  rank: number;
  mentions: number;
  mentions24hAgo: number;
  rank24hAgo: number | null;
  upvotes: number;
}

export interface SocialSnapshot {
  at: string;
  items: Buzz[];
}

/** No shorts in the top 25 most-mentioned stocks, or in a stock whose mentions tripled in a day. */
export const SOCIAL_LIMITS = { noShortRank: 25, surgeMultiple: 3, surgeMinMentions: 30 };

const num = (v: unknown) => Number(v) || 0;

/** The 100 most-mentioned stocks across the stock subreddits, right now. */
export async function fetchBuzz(fetchFn: typeof fetch = fetch): Promise<Buzz[]> {
  const res = await fetchFn(URL_ALL_STOCKS, { headers: { Accept: "application/json", "User-Agent": "LunchMoney/1.0 (personal research bot)" } });
  if (!res.ok) throw new Error(`ApeWisdom failed with HTTP ${res.status}`);
  const body = (await res.json()) as { results?: Record<string, unknown>[] };
  return (body.results ?? [])
    .map((r) => ({ ticker: String(r.ticker ?? "").toUpperCase(), rank: num(r.rank), mentions: num(r.mentions), mentions24hAgo: num(r.mentions_24h_ago), rank24hAgo: r.rank_24h_ago == null ? null : num(r.rank_24h_ago), upvotes: num(r.upvotes) }))
    .filter((b) => b.ticker && b.rank > 0);
}

/** One line for Claude about a stock's Reddit buzz, or nothing when it isn't being talked about. */
export function buzzLine(snap: SocialSnapshot | null | undefined, symbol: string): string | undefined {
  const b = snap?.items.find((x) => x.ticker === symbol);
  if (!b) return undefined;
  const was = b.mentions24hAgo > 0 ? ` (${b.mentions24hAgo} a day earlier)` : "";
  return `Reddit: #${b.rank} most mentioned stock across the stock subreddits, ${b.mentions} mentions in 24 hours${was}.`;
}

/** Why a stock is too hot to short, or null. */
export function crowdRisk(snap: SocialSnapshot | null | undefined, symbol: string): string | null {
  const b = snap?.items.find((x) => x.ticker === symbol);
  if (!b) return null;
  if (b.rank <= SOCIAL_LIMITS.noShortRank) return `${symbol} is #${b.rank} on Reddit's most-mentioned list`;
  if (b.mentions >= SOCIAL_LIMITS.surgeMinMentions && b.mentions >= SOCIAL_LIMITS.surgeMultiple * Math.max(1, b.mentions24hAgo)) return `Reddit mentions of ${symbol} jumped from ${b.mentions24hAgo} to ${b.mentions} in a day`;
  return null;
}
