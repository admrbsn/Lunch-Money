// The bot log's filters. Each event belongs to one group by its kind; "problems" cuts across
// them (any warning or error). Kept on the server so the dashboard card and the full log page agree.

export const LOG_GROUPS = {
  calls: ["daily_call", "call_skipped", "call_failed", "look_started", "look_skipped", "look_dropped", "bet_waiting"],
  trades: ["trade_opened", "trade_closed", "entry_refused", "entry_skipped", "entry_unfilled", "order_failed", "close_requested", "stale_price"],
  feeds: ["news_alert", "news_failed", "finnhub_news_failed", "finnhub_filings_failed", "calendar_refreshed", "calendar_failed", "driver_failed", "prices_partial"],
} as const;

export type LogGroup = keyof typeof LOG_GROUPS | "system";

/** What the filter buttons say, in order. */
export const LOG_FILTERS: { id: string; label: string }[] = [
  { id: "all", label: "All" },
  { id: "calls", label: "Claude" },
  { id: "trades", label: "Trades" },
  { id: "feeds", label: "News and feeds" },
  { id: "system", label: "System" },
  { id: "problems", label: "Problems" },
];

export function groupOf(kind: string): LogGroup {
  for (const [group, kinds] of Object.entries(LOG_GROUPS)) if ((kinds as readonly string[]).includes(kind)) return group as LogGroup;
  return "system";
}

/** A WHERE clause (and its values) for one filter. Unknown filters mean everything. */
export function whereFor(filter: string): { sql: string; binds: string[] } {
  if (filter === "problems") return { sql: "level IN ('warn', 'error')", binds: [] };
  if (filter === "system") {
    const known = Object.values(LOG_GROUPS).flat();
    return { sql: `kind NOT IN (${known.map(() => "?").join(", ")})`, binds: [...known] };
  }
  const kinds = (LOG_GROUPS as Record<string, readonly string[]>)[filter];
  if (kinds) return { sql: `kind IN (${kinds.map(() => "?").join(", ")})`, binds: [...kinds] };
  return { sql: "1 = 1", binds: [] };
}
