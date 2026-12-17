// Short interest from FINRA (Dec 16, 2026): how many shares are sold short, twice a month, free.
// Used to keep the bot out of crowded shorts, where a squeeze is the worst case for a short.

const QUERY = "https://api.finra.org/data/group/otcMarket/name/consolidatedShortInterest";
const TOKEN = "https://ews.fip.finra.org/fip/rest/ews/oauth2/access_token?grant_type=client_credentials";

export interface ShortInterest {
  symbol: string;
  settlementDate: string;
  sharesShort: number;
  avgDailyVolume: number;
  /** Shares short divided by average daily volume: how many normal days it would take shorts to buy back. */
  daysToCover: number;
}

/** A short is crowded at this many days to cover or more. */
export const CROWDED_DAYS_TO_COVER = 5;

const num = (v: unknown) => (typeof v === "number" ? v : Number(String(v ?? "").replace(/,/g, ""))) || 0;

/**
 * The latest short interest for each symbol. FINRA's public data may answer without a key; if it wants
 * one, pass a free "Public" API credential from FINRA's API Console (client ID and secret).
 */
export async function fetchShortInterest(symbols: string[], today: string, fetchFn: typeof fetch = fetch, creds?: { id: string; secret: string }): Promise<ShortInterest[]> {
  const headers: Record<string, string> = { Accept: "application/json", "Content-Type": "application/json" };
  if (creds) {
    const t = await fetchFn(TOKEN, { method: "POST", headers: { Authorization: `Basic ${btoa(`${creds.id}:${creds.secret}`)}` } });
    if (!t.ok) throw new Error(`FINRA sign-in failed with HTTP ${t.status}`);
    headers.Authorization = `Bearer ${((await t.json()) as { access_token?: string }).access_token ?? ""}`;
  }
  const start = new Date(Date.parse(`${today}T12:00:00Z`) - 40 * 86_400_000).toISOString().slice(0, 10);
  const res = await fetchFn(QUERY, {
    method: "POST",
    headers,
    body: JSON.stringify({
      limit: 5000,
      fields: ["symbolCode", "settlementDate", "currentShortPositionQuantity", "averageDailyVolumeQuantity", "daysToCoverQuantity"],
      domainFilters: [{ fieldName: "symbolCode", values: symbols }],
      dateRangeFilters: [{ fieldName: "settlementDate", startDate: start, endDate: today }],
    }),
  });
  if (!res.ok) throw new Error(`FINRA short interest failed with HTTP ${res.status}${res.status === 401 || res.status === 403 ? " (it wants a free API credential: see the README)" : ""}`);
  const rows = (await res.json()) as Record<string, unknown>[];
  // Keep each symbol's newest report.
  const latest = new Map<string, ShortInterest>();
  for (const r of Array.isArray(rows) ? rows : []) {
    const symbol = String(r.symbolCode ?? "");
    const settlementDate = String(r.settlementDate ?? "").slice(0, 10);
    if (!symbol || !settlementDate) continue;
    const sharesShort = num(r.currentShortPositionQuantity);
    const avgDailyVolume = num(r.averageDailyVolumeQuantity);
    const daysToCover = num(r.daysToCoverQuantity) || (avgDailyVolume > 0 ? sharesShort / avgDailyVolume : 0);
    const prev = latest.get(symbol);
    if (!prev || settlementDate > prev.settlementDate) latest.set(symbol, { symbol, settlementDate, sharesShort, avgDailyVolume, daysToCover: Math.round(daysToCover * 100) / 100 });
  }
  return [...latest.values()];
}

export async function saveShortInterest(db: D1Database, rows: ShortInterest[], nowIso: string): Promise<void> {
  if (rows.length === 0) return;
  await db.batch(
    rows.map((r) =>
      db
        .prepare("INSERT OR REPLACE INTO short_interest (symbol, settlement_date, shares_short, avg_daily_volume, days_to_cover, updated_at) VALUES (?, ?, ?, ?, ?, ?)")
        .bind(r.symbol, r.settlementDate, r.sharesShort, r.avgDailyVolume, r.daysToCover, nowIso),
    ),
  );
}

export async function loadShortInterest(db: D1Database, symbol: string): Promise<{ days_to_cover: number; settlement_date: string } | null> {
  return db.prepare("SELECT days_to_cover, settlement_date FROM short_interest WHERE symbol = ?").bind(symbol).first();
}
