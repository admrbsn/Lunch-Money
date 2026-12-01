// The calendar: earnings dates for the stocks we watch, and the big scheduled economic releases.
// Both sources are free and both are optional. With no key, that part of the calendar is simply empty,
// and the daily call is told the calendar is unknown rather than clear.

import fomc from "../../config/fomc.json";
import { WATCHED } from "./rules";

export interface CalendarRow {
  date: string;
  kind: "earnings" | "economic";
  symbol: string;
  label: string;
  detail: string | null;
}

/**
 * Economic releases worth knowing about, matched against FRED's release names.
 * Fed meeting days are NOT here: FRED lists its Fed press-release feed on every single day,
 * which put a false "Fed decision" on each date. Fed days come from fedDays() below.
 */
const RELEASES: [RegExp, string][] = [
  [/^Consumer Price Index$/i, "Inflation report (CPI)"],
  [/^Employment Situation$/i, "Jobs report"],
  [/^Gross Domestic Product$/i, "GDP"],
  [/^Personal Income and Outlays$/i, "PCE inflation and spending"],
  [/^Advance Monthly Sales for Retail and Food Services$/i, "Retail sales"],
  [/^Producer Price Index$/i, "Producer prices (PPI)"],
  [/^Weekly Petroleum Status Report$/i, "Oil inventories"],
  [/^New Residential Construction$/i, "Housing starts"],
];

const HOUR: Record<string, string> = { bmo: "before the open", amc: "after the close", dmh: "during market hours" };

export async function fetchEarnings(apiKey: string, from: string, to: string, fetchFn: typeof fetch = fetch): Promise<CalendarRow[]> {
  const res = await fetchFn(`https://finnhub.io/api/v1/calendar/earnings?from=${from}&to=${to}`, { headers: { "X-Finnhub-Token": apiKey } });
  if (!res.ok) throw new Error(`Finnhub earnings calendar failed with HTTP ${res.status}`);
  const body = (await res.json()) as { earningsCalendar?: { date?: string; symbol?: string; hour?: string }[] };
  const watch = new Set<string>(WATCHED);
  return (body.earningsCalendar ?? [])
    .filter((e) => e.date && e.symbol && watch.has(e.symbol))
    .map((e) => ({ date: e.date as string, kind: "earnings" as const, symbol: e.symbol as string, label: `${e.symbol} earnings`, detail: HOUR[e.hour ?? ""] ?? null }));
}

export async function fetchEconomic(apiKey: string, from: string, to: string, fetchFn: typeof fetch = fetch): Promise<CalendarRow[]> {
  const q = new URLSearchParams({ api_key: apiKey, file_type: "json", realtime_start: from, realtime_end: to, include_release_dates_with_no_data: "true", sort_order: "asc", limit: "1000" });
  const res = await fetchFn(`https://api.stlouisfed.org/fred/releases/dates?${q}`);
  if (!res.ok) throw new Error(`FRED release calendar failed with HTTP ${res.status}`);
  const body = (await res.json()) as { release_dates?: { release_name?: string; date?: string }[] };
  const out: CalendarRow[] = [];
  for (const r of body.release_dates ?? []) {
    const hit = RELEASES.find(([re]) => re.test(r.release_name ?? ""));
    if (hit && r.date && r.date >= from && r.date <= to) out.push({ date: r.date, kind: "economic", symbol: "", label: hit[1], detail: null });
  }
  return out;
}

/**
 * Fed decision days in a date range, from the Fed's own published schedule (config/fomc.json).
 * The list is short and set a year or more ahead, so it is kept in the repo, not fetched.
 */
export function fedDays(from: string, to: string): CalendarRow[] {
  return (fomc.decisions as { date: string; projections?: boolean }[])
    .filter((d) => d.date >= from && d.date <= to)
    .map((d) => ({ date: d.date, kind: "economic" as const, symbol: "", label: "Fed rate decision", detail: d.projections ? "2:00 PM Eastern, with new projections" : "2:00 PM Eastern" }));
}

/** The last Fed day the list knows about. Past it, the calendar can no longer vouch for Fed days. */
export const FED_DAYS_END: string = (fomc.decisions as { date: string }[]).map((d) => d.date).sort().at(-1) ?? "";

export async function saveCalendar(db: D1Database, rows: CalendarRow[]): Promise<void> {
  // D1 allows a limited batch size, and a week of rows is small, so chunks of 40 are plenty.
  for (let i = 0; i < rows.length; i += 40) {
    await db.batch(
      rows.slice(i, i + 40).map((r) =>
        db.prepare("INSERT OR IGNORE INTO calendar (date, kind, symbol, label, detail) VALUES (?, ?, ?, ?, ?)").bind(r.date, r.kind, r.symbol, r.label, r.detail),
      ),
    );
  }
}

/** Plain-language calendar lines for one stock over a date range: its own earnings plus every economic release. */
export async function calendarFor(db: D1Database, symbol: string, from: string, to: string): Promise<string[]> {
  const { results } = await db
    .prepare("SELECT date, label, detail FROM calendar WHERE date >= ? AND date <= ? AND (symbol = ? OR kind = 'economic') ORDER BY date LIMIT 12")
    .bind(from, to, symbol)
    .all<{ date: string; label: string; detail: string | null }>();
  return results.map((r) => `${r.date}: ${r.label}${r.detail ? ` (${r.detail})` : ""}`);
}
