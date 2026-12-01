import type { RampStage } from "./ramp";

export interface SizeInput {
  priceCents: number;
  /** Distance from entry to stop, as a fraction of price (0.035 = 3.5%). */
  stopPct: number;
  side: "long" | "short";
  stage: RampStage;
  /** Half size for the riskier sleeves. */
  sizeFactor?: number;
}

export interface SizeResult {
  qty: number;
  notionalCents: number;
  riskCents: number;
  reason?: string;
}

/**
 * Size a bet so that hitting the stop loses about the stage's risk per bet,
 * never more than the stage's position cap. Shorts must be whole shares.
 * Returns qty 0 with a reason when no valid size exists.
 */
export function sizeBet(input: SizeInput): SizeResult {
  const { priceCents, stopPct, side, stage, sizeFactor = 1 } = input;
  const none = (reason: string): SizeResult => ({ qty: 0, notionalCents: 0, riskCents: 0, reason });

  if (!(priceCents > 0)) return none("no price");
  if (!(stopPct > 0 && stopPct < 0.5)) return none("stop distance out of range");
  if (!(sizeFactor > 0 && sizeFactor <= 1)) return none("size factor out of range");

  const byRisk = (stage.riskCents * sizeFactor) / stopPct;
  const capped = Math.min(byRisk, stage.positionCents * sizeFactor);

  let qty = capped / priceCents;
  if (side === "short") {
    qty = Math.floor(qty);
    if (qty < 1) return none("one whole share costs more than this stage allows for a short");
  } else {
    qty = Math.floor(qty * 1000) / 1000; // fractional shares, 3 decimals
    if (qty <= 0) return none("size rounds to zero");
  }

  const notionalCents = Math.round(qty * priceCents);
  return { qty, notionalCents, riskCents: Math.round(notionalCents * stopPct) };
}
