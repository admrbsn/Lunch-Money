// A second opinion on "why is it moving": Finnhub's company news and its list of SEC filings.
// Both are asked only for the day's few candidates, so this is a handful of requests a day.
// Each is optional: with no key, or on any failure, the packet says "unknown" rather than "none".

const BASE = "https://finnhub.io/api/v1";

async function get<T>(apiKey: string, path: string, fetchFn: typeof fetch): Promise<T> {
  const res = await fetchFn(`${BASE}${path}`, { headers: { "X-Finnhub-Token": apiKey } });
  if (!res.ok) throw new Error(`Finnhub ${path.split("?")[0]} failed with HTTP ${res.status}`);
  return (await res.json()) as T;
}

/** Recent headlines for one company, newest first. */
export async function fetchCompanyNews(apiKey: string, symbol: string, from: string, to: string, fetchFn: typeof fetch = fetch): Promise<string[]> {
  const items = await get<{ headline?: string; datetime?: number }[]>(apiKey, `/company-news?symbol=${encodeURIComponent(symbol)}&from=${from}&to=${to}`, fetchFn);
  return (Array.isArray(items) ? items : [])
    .filter((i) => i.headline)
    .sort((a, b) => (b.datetime ?? 0) - (a.datetime ?? 0))
    .slice(0, 8)
    .map((i) => String(i.headline).slice(0, 200));
}

/** What each form means, in a few words. Forms not listed here are ignored. */
const FORMS: [RegExp, string][] = [
  [/^8-K/, "8-K (a material event: results, a deal, an executive change)"],
  [/^10-Q/, "10-Q (quarterly report)"],
  [/^10-K/, "10-K (annual report)"],
  [/^(S-1|S-3|424B)/, "share or debt offering paperwork"],
  [/^SC 13D/, "13D (an investor took or changed a large active stake)"],
];

/** Recent SEC filings for one company as plain lines, newest first. Insider trades (Form 4) are counted, not listed. */
export async function fetchFilings(apiKey: string, symbol: string, from: string, to: string, fetchFn: typeof fetch = fetch): Promise<string[]> {
  const items = await get<{ form?: string; filedDate?: string }[]>(apiKey, `/stock/filings?symbol=${encodeURIComponent(symbol)}&from=${from}&to=${to}`, fetchFn);
  const lines: string[] = [];
  let insider = 0;
  for (const f of Array.isArray(items) ? items : []) {
    const form = String(f.form ?? "").toUpperCase();
    const date = String(f.filedDate ?? "").slice(0, 10);
    if (!date) continue;
    if (form === "4") {
      insider++;
      continue;
    }
    const hit = FORMS.find(([re]) => re.test(form));
    if (hit && lines.length < 6) lines.push(`${date}: ${hit[1]}`);
  }
  if (insider > 0) lines.push(`${insider} insider trade ${insider === 1 ? "filing" : "filings"} (Form 4) in this period.`);
  if (lines.length === 0) lines.push("No notable SEC filings in the last 14 days.");
  return lines;
}

/**
 * The last few quarters' earnings against what analysts expected: one line each, newest first. Big beats
 * matter because of post-earnings drift: stocks that beat by a wide margin have tended to keep rising for
 * weeks, and big misses to keep falling. The effect is documented but has weakened as more traders know it.
 */
export async function fetchEarningsSurprises(apiKey: string, symbol: string, fetchFn: typeof fetch = fetch): Promise<string[]> {
  const items = await get<{ period?: string; actual?: number | null; estimate?: number | null; surprisePercent?: number | null }[]>(apiKey, `/stock/earnings?symbol=${encodeURIComponent(symbol)}&limit=4`, fetchFn);
  const lines: string[] = [];
  for (const e of Array.isArray(items) ? items : []) {
    if (!e.period || typeof e.actual !== "number" || typeof e.estimate !== "number") continue;
    const pct = typeof e.surprisePercent === "number" ? e.surprisePercent : e.estimate !== 0 ? ((e.actual - e.estimate) / Math.abs(e.estimate)) * 100 : null;
    const word = pct === null ? "" : pct >= 0 ? `, beat by ${pct.toFixed(1)}%` : `, missed by ${Math.abs(pct).toFixed(1)}%`;
    lines.push(`Quarter ending ${e.period}: earnings per share ${e.actual.toFixed(2)} vs ${e.estimate.toFixed(2)} expected${word}.`);
    if (lines.length >= 4) break;
  }
  if (lines.length === 0) lines.push("No earnings history available.");
  return lines;
}

/**
 * What insiders did in the last 90 days, in one line. Open-market purchases (code P) are the signal worth
 * having: an executive spending their own money. Sales are much weaker: most are planned or for taxes.
 */
export async function fetchInsiderLine(apiKey: string, symbol: string, from: string, fetchFn: typeof fetch = fetch): Promise<string> {
  const body = await get<{ data?: { name?: string; change?: number; transactionCode?: string; transactionPrice?: number }[] }>(apiKey, `/stock/insider-transactions?symbol=${encodeURIComponent(symbol)}&from=${from}`, fetchFn);
  const rows = Array.isArray(body?.data) ? body.data : [];
  const value = (r: { change?: number; transactionPrice?: number }) => Math.abs(Number(r.change) || 0) * (Number(r.transactionPrice) || 0);
  const buys = rows.filter((r) => r.transactionCode === "P");
  const sells = rows.filter((r) => r.transactionCode === "S");
  const money = (n: number) => (n >= 1e6 ? `$${(n / 1e6).toFixed(1)}M` : `$${Math.round(n / 1e3)}K`);
  const buyers = new Set(buys.map((r) => r.name)).size;
  const buyText = buys.length ? `${buys.length} open-market ${buys.length === 1 ? "buy" : "buys"} by ${buyers} ${buyers === 1 ? "insider" : "insiders"} (${money(buys.reduce((n, r) => n + value(r), 0))})` : "no open-market buys";
  const sellText = sells.length ? `${sells.length} ${sells.length === 1 ? "sale" : "sales"} (${money(sells.reduce((n, r) => n + value(r), 0))})` : "no sales";
  return `Insiders, last 90 days: ${buyText}; ${sellText}.`;
}
