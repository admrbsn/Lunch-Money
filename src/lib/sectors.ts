// Groups of stocks that tend to move together, for the cap on open bets per group (Dec 16, 2026).
// Finer than the 11 official sectors on purpose: six homebuilders, or five chip makers, falling on the
// same day are one bet, not five. ETFs sit with the stocks they hold; SPY, QQQ and IWM are their own group.

const GROUPS: Record<string, readonly string[]> = {
  Airlines: ["JETS", "DAL", "UAL", "AAL", "LUV", "ALK", "JBLU"],
  Energy: ["XLE", "XOP", "XOM", "CVX", "COP", "EOG", "OXY", "DVN", "MPC", "VLO", "PSX", "SLB", "HAL", "FANG", "APA", "KMI", "WMB"],
  Housing: ["ITB", "DHI", "LEN", "PHM", "TOL", "NVR", "KBH", "HD", "LOW", "BLDR", "SHW"],
  Banks: ["KRE", "JPM", "BAC", "WFC", "C", "USB", "PNC", "TFC", "KEY", "RF", "CFG", "FITB", "HBAN", "ZION", "MTB"],
  "Other financials": ["XLF", "GS", "MS", "AXP", "BLK", "SCHW", "V", "MA", "PYPL", "COF", "COIN"],
  Retail: ["XRT", "XLY", "WMT", "TGT", "COST", "AMZN", "BBY", "DG", "DLTR", "ROST", "TJX", "M", "KSS", "ULTA", "LULU", "NKE"],
  Restaurants: ["SBUX", "MCD", "CMG", "YUM"],
  Travel: ["ABNB", "BKNG", "MAR", "CCL", "RCL"],
  "Chip makers": ["SMH", "NVDA", "AVGO", "AMD", "INTC", "QCOM", "TXN", "MU", "AMAT"],
  "Software and internet": ["XLK", "MSFT", "GOOGL", "META", "ORCL", "CRM", "ADBE", "NOW", "INTU", "NFLX", "UBER", "PLTR", "PANW", "SHOP", "SNOW", "CRWD"],
  "Tech hardware": ["AAPL", "CSCO", "IBM", "DELL"],
  "Media and telecom": ["XLC", "DIS", "CMCSA", "T", "VZ", "TMUS"],
  "Health care": ["XLV", "UNH", "JNJ", "LLY", "PFE", "MRK", "ABBV", "TMO", "ABT", "AMGN", "GILD", "BMY", "CVS", "MRNA", "ISRG"],
  Industrials: ["XLI", "BA", "CAT", "DE", "GE", "HON", "UPS", "FDX", "LMT", "RTX", "UNP", "MMM"],
  "Consumer staples": ["XLP", "PG", "KO", "PEP", "PM", "MDLZ", "CL"],
  Autos: ["TSLA", "GM", "F"],
  Utilities: ["XLU", "NEE", "DUK", "SO"],
  Materials: ["XLB", "LIN", "FCX", "NEM"],
  "Real estate": ["XLRE", "AMT"],
  "Broad market": ["SPY", "QQQ", "IWM"],
};

const OF: Record<string, string> = Object.fromEntries(Object.entries(GROUPS).flatMap(([group, symbols]) => symbols.map((s) => [s, group])));

/** The group a symbol belongs to. A symbol nobody listed is its own group, so the cap never blocks it wrongly. */
export function groupOf(symbol: string): string {
  return OF[symbol] ?? symbol;
}

/** Every symbol in the same group, the symbol itself included. */
export function sameGroup(symbol: string): string[] {
  const g = OF[symbol];
  return g ? [...GROUPS[g]] : [symbol];
}

export const SECTOR_GROUPS = GROUPS;
