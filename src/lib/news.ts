// News poller: the first piece of the context layer.
// Asks Alpaca for headlines newer than the last one seen, runs them through the watchlist
// filter (plain code, zero tokens), stores the matches, and sends the "alert" tier to Telegram.

import watchlistJson from "../../config/watchlist.json";
import type { AlpacaNewsItem } from "./alpaca";
import { setStatus } from "./db";
import { WATCHED } from "./rules";
import { easternDayStart } from "./time";
import { matchHeadline, type Watchlist } from "./watchlist";

export const WATCHLIST = watchlistJson as unknown as Watchlist;

/** Alpaca tags news by company, not by ETF, so we ask by company ticker. */
export const NEWS_SYMBOLS: string[] = [...new Set([...WATCHLIST.groups.flatMap((g) => Object.keys(g.companies)), ...WATCHED])];

export const NEWS = {
  /** Poll on minutes divisible by this. */
  everyMinutes: 10,
  /** Headlines handled per poll, to stay inside the free plan's CPU limit. The rest wait for the next poll. */
  perPoll: 15,
  /** Tickers per request. The list is split into groups this size, and each poll takes the next group in turn. */
  perRequest: 80,
  /** On the very first poll, look back this far. */
  firstLookbackMinutes: 120,
} as const;

export interface NewsCtx {
  db: D1Database;
  now: Date;
  settings: Record<string, unknown>;
  fetchNews(symbols: string[], limit: number, opts: { start: string; sort: "asc" }): Promise<AlpacaNewsItem[]>;
  notify(kind: string, text: string, level?: "info" | "warn" | "error"): Promise<unknown>;
  watchlist?: Watchlist;
}

export async function pollNews(c: NewsCtx): Promise<{ seen: number; stored: number; alerted: number }> {
  const list = c.watchlist ?? WATCHLIST;
  // Which group this poll covers. Each group keeps its own place in the news.
  const groups = Math.ceil(NEWS_SYMBOLS.length / NEWS.perRequest);
  const g = Math.floor(c.now.getTime() / (NEWS.everyMinutes * 60_000)) % groups;
  const symbols = NEWS_SYMBOLS.slice(g * NEWS.perRequest, (g + 1) * NEWS.perRequest);
  const cursors = (c.settings.news_cursors ?? {}) as Record<string, string>;
  const cursor = cursors[g] ?? new Date(c.now.getTime() - NEWS.firstLookbackMinutes * 60_000).toISOString();
  const items = await c.fetchNews(symbols, NEWS.perPoll, { start: cursor, sort: "asc" });

  const maxAlerts = Number(c.settings.max_news_alerts_per_day ?? 12);
  const sentToday = await c.db
    .prepare("SELECT COUNT(*) AS n FROM events WHERE kind = 'news_alert' AND created_at >= datetime(?)")
    .bind(easternDayStart(c.now.getTime()).toISOString())
    .first<{ n: number }>();
  let alerts = sentToday?.n ?? 0;

  let stored = 0;
  let alerted = 0;
  let newest = cursor;
  for (const item of items) {
    if (item.created_at > newest) newest = item.created_at;
    const match = matchHeadline(item.headline, list)[0];
    if (!match) continue;

    const res = await c.db
      .prepare(
        "INSERT OR IGNORE INTO headlines (dedupe_key, source, headline, url, group_id, phrase, tier, symbols, published_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .bind(`alpaca:${item.id}`, item.source ?? "alpaca", item.headline, item.url ?? null, match.group, match.phrase, match.tier, JSON.stringify(item.symbols ?? []), item.created_at)
      .run();
    if (!res.meta.changes) continue; // seen before
    stored++;

    if (match.tier === "alert" && alerts < maxAlerts) {
      const tickers = (item.symbols ?? []).slice(0, 5).join(", ");
      await c.notify("news_alert", `NEWS (${match.group}: "${match.phrase}")\n${item.headline}${tickers ? `\nTickers: ${tickers}` : ""}${item.url ? `\n${item.url}` : ""}`);
      alerts++;
      alerted++;
    }
  }

  // Move the cursor one second past the newest headline, so the next poll starts after it.
  if (items.length > 0) await setStatus(c.db, "news_cursors", { ...cursors, [g]: new Date(Date.parse(newest) + 1000).toISOString() });
  return { seen: items.length, stored, alerted };
}
