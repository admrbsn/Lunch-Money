// Number feeds: the market backdrop. A handful of daily readings from FRED (free, one key)
// that say what kind of day it is: rates, fear, oil, the dollar, credit.
//
// These are end-of-day numbers and FRED posts them a day or so late. That is fine for a backdrop,
// and every line says which day it is from, so nothing stale is passed off as live.

export interface Series {
  id: string;
  label: string;
  /** How to print a value. */
  unit: "pct" | "usd" | "index";
  /** What it tends to move. Shown on the dashboard. */
  touches: string;
  note: string;
}

export const SERIES: Series[] = [
  { id: "DGS10", label: "10-year yield", unit: "pct", touches: "Banks, builders, growth", note: "Rising yields weigh on homebuilders and high-priced growth stocks." },
  { id: "DGS2", label: "2-year yield", unit: "pct", touches: "Fed expectations", note: "Tracks what the market expects the Fed to do next." },
  { id: "VIXCLS", label: "VIX (fear gauge)", unit: "index", touches: "Everything", note: "Under 15 is calm. Over 25 is a nervous market." },
  { id: "DCOILWTICO", label: "Crude oil (WTI)", unit: "usd", touches: "Energy, airlines", note: "Falling crude helps airlines and hurts oil producers." },
  { id: "DTWEXBGS", label: "US dollar index", unit: "index", touches: "Exporters, metals", note: "A stronger dollar weighs on exporters and commodities." },
  { id: "BAMLH0A0HYM2", label: "Junk bond spread", unit: "pct", touches: "Risk appetite", note: "Widening means lenders are getting nervous." },
];

export interface Reading {
  series: string;
  date: string;
  value: number;
}

/** The last few weeks of one series, newest first. FRED marks a missing day with ".", which is dropped. */
export async function fetchSeries(apiKey: string, id: string, fetchFn: typeof fetch = fetch): Promise<Reading[]> {
  const q = new URLSearchParams({ series_id: id, api_key: apiKey, file_type: "json", sort_order: "desc", limit: "45" });
  const res = await fetchFn(`https://api.stlouisfed.org/fred/series/observations?${q}`);
  if (!res.ok) throw new Error(`FRED ${id} failed with HTTP ${res.status}`);
  const body = (await res.json()) as { observations?: { date?: string; value?: string }[] };
  const out: Reading[] = [];
  for (const o of body.observations ?? []) {
    const value = Number(o.value);
    if (o.date && o.value !== "." && Number.isFinite(value)) out.push({ series: id, date: o.date, value });
  }
  return out;
}

export async function saveReadings(db: D1Database, rows: Reading[]): Promise<void> {
  for (let i = 0; i < rows.length; i += 40) {
    await db.batch(rows.slice(i, i + 40).map((r) => db.prepare("INSERT OR REPLACE INTO drivers (series, date, value) VALUES (?, ?, ?)").bind(r.series, r.date, r.value)));
  }
}

export interface Driver {
  id: string;
  label: string;
  touches: string;
  note: string;
  unit: Series["unit"];
  date: string;
  value: number;
  /** Change from the reading before, and from about a month (21 readings) before. Null when there is no earlier reading. */
  dayChange: number | null;
  monthChange: number | null;
  /** Oldest to newest, for a small chart. */
  recent: number[];
}

/** The latest reading of each series with its recent changes. A series with no data is left out. */
export async function loadDrivers(db: D1Database): Promise<Driver[]> {
  const out: Driver[] = [];
  for (const s of SERIES) {
    const { results } = await db.prepare("SELECT date, value FROM drivers WHERE series = ? ORDER BY date DESC LIMIT 30").bind(s.id).all<{ date: string; value: number }>();
    if (results.length === 0) continue;
    const month = results[Math.min(21, results.length - 1)];
    out.push({
      id: s.id,
      label: s.label,
      touches: s.touches,
      note: s.note,
      unit: s.unit,
      date: results[0].date,
      value: results[0].value,
      dayChange: results[1] ? results[0].value - results[1].value : null,
      monthChange: results.length > 5 ? results[0].value - month.value : null,
      recent: results.map((r) => r.value).reverse(),
    });
  }
  return out;
}

export function fmtValue(unit: Series["unit"], v: number): string {
  return unit === "pct" ? `${v.toFixed(2)}%` : unit === "usd" ? `$${v.toFixed(2)}` : v.toFixed(1);
}

/** A change in the series' own terms: points for yields and indexes, percent for prices. */
export function fmtChange(unit: Series["unit"], now: number, change: number): string {
  const sign = change >= 0 ? "+" : "-";
  if (unit === "usd") {
    const before = now - change;
    return `${sign}${Math.abs(before ? (change / before) * 100 : 0).toFixed(1)}%`;
  }
  return `${sign}${Math.abs(change).toFixed(unit === "pct" ? 2 : 1)}`;
}

/** Plain lines for Claude. Each one carries its date, because these readings are a day or more old. */
export function backdropLines(drivers: Driver[]): string[] {
  return drivers.map((d) => {
    const parts = [`${d.label}: ${fmtValue(d.unit, d.value)} at the close on ${d.date}`];
    const moves: string[] = [];
    if (d.dayChange !== null) moves.push(`${fmtChange(d.unit, d.value, d.dayChange)} on the day`);
    if (d.monthChange !== null) moves.push(`${fmtChange(d.unit, d.value, d.monthChange)} over a month`);
    if (moves.length) parts.push(`(${moves.join(", ")})`);
    return parts.join(" ");
  });
}
