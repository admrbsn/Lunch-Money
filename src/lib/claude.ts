// The one place the bot talks to Claude: the daily call.
// Claude gets a packet of context for a few stocks and must answer through a fixed form,
// so the reply is always machine-readable. It never sees account details or keys.

import type { History } from "./history";

export interface Packet {
  symbol: string;
  price: number;
  /** Why this stock is on the list today. */
  why: string;
  headlines: string[];
  /** Recent SEC filings, as plain lines. */
  filings: string[];
  history: History;
  /** Textbook chart readings by name: moving averages, RSI, Bollinger Bands, MACD, breakout levels. */
  technicals: string[];
  /** Scheduled events in the next few days: earnings for this stock, big economic releases. */
  calendar: string[];
}

export interface CandidateView {
  symbol: string;
  /** "short" is a bet that the stock falls. Only allowed when shorting is switched on. */
  verdict: "buy" | "short" | "pass";
  expected: "up" | "down" | "unclear";
  confidence: number;
  reason: string;
}

export interface Pick {
  symbol: string;
  side: "long" | "short";
  holdDays: number;
  thesis: string;
  wrongIf: string;
}

export interface DailyCall {
  marketRead: string;
  candidates: CandidateView[];
  /** The stocks to buy today, best first. Empty means no bet. */
  picks: Pick[];
}

export interface ClaudeResult {
  call: DailyCall;
  model: string;
  inputTokens: number;
  outputTokens: number;
}

export const SYSTEM = `You make small, paper-money trading calls for an experiment called Lunch Money: one each morning, and up to a few more during the day when something happens (a new headline, a sudden move). When a look is a midday one, the backdrop says so and says what triggered it.

You are given a short list of US stocks that are in the news or moving today. For each you get: today's move, recent headlines, recent SEC filings, how the stock behaved after similar moves in the past, where it sits in its trend, a few textbook chart readings (moving averages and their crosses, RSI, Bollinger Bands, MACD, 20-day breakout levels, the 52-week range), and what is on the calendar. You may also get a market backdrop: how the broad market is doing today, and recent closes for rates, the VIX, oil, the dollar and credit.

Your job:
1. For every stock, say whether you expect it to be higher or lower over the next few trading days, and how confident you are. These direction calls are all scored later, including the ones not traded, so be honest rather than agreeable. "unclear" is a fine answer.
2. Pick the stocks to bet on, best first, up to the limit given with the candidates (buys only unless the prompt says shorting is on; about a $100 position each, held 1 to 5 trading days, with a 5% stop-loss). The limit is a ceiling, not a target: pick none if nothing is good enough, and never add a weaker pick to fill the list. No bet is the right call on many days.

How to think:
- The question is always: what does the market not already know? A headline everyone has read is usually in the price already.
- Weigh the history. If similar moves in this stock usually reversed, a continuation thesis needs a strong reason.
- You may cite the chart readings by name ("RSI is oversold", "a breakout above the 20-day high", "a golden cross") when they bear on your view, and say which way the textbook reads them. Treat them as a description of where the price sits, not a forecast: in this project's own backtests, mechanical rules built on signals like these mostly failed. Where a textbook reading and the stock's own history after similar moves disagree, the history wins.
- A small sample (under about 10 similar days) is weak evidence. Say so.
- Earnings or a major economic release inside the holding period is a coin flip you did not choose. Avoid it or shorten the hold.
- Use the backdrop to tell a stock moving on its own from one moving with the whole market. The rate, VIX, oil, dollar and credit readings are end-of-day and dated: they are context, not today's news.
- A filing line tells you that something was filed and what kind, not what it says. Do not guess its contents.
- On a midday look, the trigger is why you were asked, not a reason to buy. A sudden move with no explanation in the packet is unexplained, and chasing it is usually wrong.
- When shorting is on, a short is a bet that the stock falls. It is the riskier side: a stock can gap up overnight past the stop, a falling stock in an uptrend usually bounces (this project's one passing rule buys exactly those dips), and good news can arrive at any time. Short only for a specific reason the packet supports, such as bad news the price has not finished absorbing, and never just because a stock went up a lot. Shorts are whole shares, so expensive stocks may be refused.
- Confidence decides whether a view becomes a bet. Give 3 or more only when the packet shows a specific reason this stock should move your way. A pick with confidence 1 or 2 is thrown out, so if 2 is your honest number, mark it pass and say why.
- Do not invent facts. Use only what is in the packet. If the headlines do not explain the move, say the move is unexplained.

Keep every text field to one or two plain sentences.`;

const TOOL = {
  name: "submit_call",
  description: "Submit today's call.",
  input_schema: {
    type: "object",
    properties: {
      market_read: { type: "string", description: "One or two sentences on what stands out today." },
      candidates: {
        type: "array",
        items: {
          type: "object",
          properties: {
            symbol: { type: "string" },
            verdict: { type: "string", enum: ["buy", "short", "pass"], description: "buy = bet it rises. short = bet it falls (only when the prompt says shorting is on). pass = no bet." },
            expected: { type: "string", enum: ["up", "down", "unclear"], description: "Direction over the next 3 trading days." },
            confidence: { type: "integer", minimum: 1, maximum: 5, description: "1 = a guess, 3 = a real edge you can explain, 5 = rare. Only 3 or higher can be a pick." },
            reason: { type: "string" },
          },
          required: ["symbol", "verdict", "expected", "confidence", "reason"],
        },
      },
      picks: {
        type: "array",
        description: "Stocks to bet on, best first: each must be marked buy or short above. Empty for no bet.",
        items: {
          type: "object",
          properties: {
            symbol: { type: "string" },
            hold_days: { type: "integer", minimum: 1, maximum: 5 },
            thesis: { type: "string", description: "Why it should work." },
            wrong_if: { type: "string", description: "What would show the thesis is wrong." },
          },
          required: ["symbol", "hold_days", "thesis", "wrong_if"],
        },
      },
    },
    required: ["market_read", "candidates", "picks"],
  },
} as const;

export function buildPrompt(date: string, packets: Packet[], maxPicks: number, backdrop: string[] = [], allowShorts = false): string {
  const sides = allowShorts
    ? "Shorting is on: a pick may be a buy (verdict buy, expected up) or a short (verdict short, expected down)."
    : "Shorting is off: every pick is a buy. Do not use the short verdict.";
  const market = backdrop.length ? `Market backdrop:\n${backdrop.map((l) => `- ${l}`).join("\n")}\n\n` : "";
  return `Today is ${date}. You may pick at most ${maxPicks} today. ${sides}\n\n${market}Here are today's candidates.\n\n${JSON.stringify(packets, null, 1)}\n\nAnswer only by calling the submit_call tool, exactly once. Do not answer in plain text.`;
}

/** Checks Claude's answer against what was asked. Anything off becomes "no bet" rather than a guess. */
/** A pick needs at least this confidence (out of 5). Below it, the view is kept and scored but nothing is bought. */
export const MIN_PICK_CONFIDENCE = 3;

export function parseCall(input: unknown, symbols: string[], maxPicks = 1, allowShorts = false): DailyCall {
  const o = (input ?? {}) as Record<string, unknown>;
  const text = (v: unknown) => (typeof v === "string" ? v.slice(0, 600) : "");
  const seen = new Set<string>();
  const candidates: CandidateView[] = [];
  for (const raw of Array.isArray(o.candidates) ? o.candidates : []) {
    const c = (raw ?? {}) as Record<string, unknown>;
    const symbol = String(c.symbol ?? "").toUpperCase();
    if (!symbols.includes(symbol) || seen.has(symbol)) continue;
    seen.add(symbol);
    candidates.push({
      symbol,
      verdict: c.verdict === "buy" ? "buy" : c.verdict === "short" && allowShorts ? "short" : "pass",
      expected: c.expected === "up" || c.expected === "down" ? c.expected : "unclear",
      confidence: Math.min(5, Math.max(1, Math.round(Number(c.confidence)) || 1)),
      reason: text(c.reason),
    });
  }
  // Anything Claude skipped still gets a row, so every candidate is scored.
  for (const s of symbols) if (!seen.has(s)) candidates.push({ symbol: s, verdict: "pass", expected: "unclear", confidence: 1, reason: "No view given." });

  // A pick must be one of today's candidates and consistent: buy with expected up, or (when shorting is on)
  // short with expected down. Anything else is dropped.
  const picks: Pick[] = [];
  for (const raw of Array.isArray(o.picks) ? o.picks : []) {
    const p = (raw ?? {}) as Record<string, unknown>;
    const symbol = String(p.symbol ?? "").toUpperCase();
    const view = candidates.find((c) => c.symbol === symbol);
    const side = view?.verdict === "buy" && view.expected === "up" ? "long" : view?.verdict === "short" && view.expected === "down" ? "short" : null;
    if (!view || !side) continue;
    // A weak view is recorded and scored, but it is not a bet.
    if (view.confidence < MIN_PICK_CONFIDENCE) continue;
    if (picks.some((x) => x.symbol === symbol) || picks.length >= maxPicks) continue;
    picks.push({ symbol, side, holdDays: Math.min(5, Math.max(1, Math.round(Number(p.hold_days)) || 3)), thesis: text(p.thesis), wrongIf: text(p.wrong_if) });
  }
  for (const c of candidates) if (!picks.some((p) => p.symbol === c.symbol)) c.verdict = "pass";

  return { marketRead: text(o.market_read), candidates, picks };
}

export class ClaudeError extends Error {
  constructor(
    public status: number,
    detail = "",
  ) {
    super(`Claude request failed with HTTP ${status}${detail ? `: ${detail}` : ""}`);
  }
}

export async function askClaude(apiKey: string, model: string, date: string, packets: Packet[], maxPicks: number, backdrop: string[] = [], allowShorts = false, fetchFn: typeof fetch = fetch): Promise<ClaudeResult> {
  const res = await fetchFn("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": apiKey, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({
      model,
      // Room for the model's own thinking as well as the answer.
      max_tokens: 8000,
      system: SYSTEM,
      tools: [TOOL],
      // Current models refuse a forced tool call (HTTP 400), so the tool is offered and the prompt asks for it.
      // An answer that does not use the tool counts as a failed try.
      tool_choice: { type: "auto" },
      messages: [{ role: "user", content: buildPrompt(date, packets, maxPicks, backdrop, allowShorts) }],
    }),
  });
  // Errors carry the status and Anthropic's own short reason, never the key.
  if (!res.ok) {
    const reason = await res.json().then((b) => String((b as { error?: { message?: string } }).error?.message ?? "").slice(0, 200)).catch(() => "");
    throw new ClaudeError(res.status, reason);
  }
  const body = (await res.json()) as { model?: string; content?: { type: string; input?: unknown }[]; usage?: { input_tokens?: number; output_tokens?: number } };
  const tool = (body.content ?? []).find((b) => b.type === "tool_use");
  if (!tool) throw new Error("Claude answered without using the call form");
  return {
    call: parseCall(tool?.input, packets.map((p) => p.symbol), maxPicks, allowShorts),
    model: body.model ?? model,
    inputTokens: body.usage?.input_tokens ?? 0,
    outputTokens: body.usage?.output_tokens ?? 0,
  };
}

/** What a request cost, in cents, from the per-million-token prices in settings. */
export function costCents(inputTokens: number, outputTokens: number, inPerMtok: number, outPerMtok: number): number {
  return Math.round(((inputTokens * inPerMtok + outputTokens * outPerMtok) / 1_000_000) * 1000) / 1000;
}
