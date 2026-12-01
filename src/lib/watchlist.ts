// Headline filter: plain code, zero tokens. The list itself lives in config/watchlist.json.

export interface WatchRule {
  tier: "alert" | "brief";
  phrases: string[];
  standalone?: boolean;
  extra_context?: string[];
  bias?: Record<string, string>;
  note?: string;
}

export interface WatchGroup {
  id: string;
  etfs: string[];
  context_terms: string[];
  companies: Record<string, string[]>;
  rules: WatchRule[];
}

export interface Watchlist {
  mute: string[];
  groups: WatchGroup[];
}

export interface Match {
  group: string;
  phrase: string;
  tier: "alert" | "brief";
  etfs: string[];
  bias: Record<string, string>;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Whole-phrase, case-insensitive match. "strike" does not match "striker". */
function has(text: string, phrase: string): boolean {
  return new RegExp(`(^|[^a-z0-9])${escapeRe(phrase.toLowerCase())}($|[^a-z0-9])`).test(text);
}

/** Tickers match in capitals only, so "LOW" the ticker is not "low" the word. */
function hasTicker(raw: string, ticker: string): boolean {
  return new RegExp(`(^|[^A-Za-z0-9])${escapeRe(ticker)}($|[^A-Za-z0-9])`).test(raw);
}

/**
 * Returns every rule a headline matches. A rule counts only if the headline also
 * mentions the group's context (a sector word, company name, or ticker), unless
 * the rule is marked standalone. Muted phrases drop the headline entirely.
 * "alert" matches are listed before "brief" matches.
 */
export function matchHeadline(headline: string, list: Watchlist): Match[] {
  const text = headline.toLowerCase();
  if (list.mute.some((m) => has(text, m))) return [];

  const matches: Match[] = [];
  for (const group of list.groups) {
    const inContext =
      group.context_terms.some((t) => has(text, t)) ||
      Object.entries(group.companies).some(
        ([ticker, names]) => hasTicker(headline, ticker) || names.some((n) => has(text, n)),
      ) ||
      group.etfs.some((e) => hasTicker(headline, e));

    for (const rule of group.rules) {
      const phrase = rule.phrases.find((p) => has(text, p));
      if (!phrase) continue;
      if (!rule.standalone && !inContext) continue;
      if (rule.extra_context && !rule.extra_context.some((t) => has(text, t))) continue;
      matches.push({ group: group.id, phrase, tier: rule.tier, etfs: group.etfs, bias: rule.bias ?? {} });
    }
  }
  return matches.sort((a, b) => (a.tier === b.tier ? 0 : a.tier === "alert" ? -1 : 1));
}
