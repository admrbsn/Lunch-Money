// Ramp stages: the bot starts small and a human moves it up. Money is in cents.
export interface RampStage {
  positionCents: number;
  maxOpen: number;
  riskCents: number;
}

export const RAMP: Record<number, RampStage> = {
  1: { positionCents: 10_000, maxOpen: 2, riskCents: 400 },
  2: { positionCents: 17_500, maxOpen: 3, riskCents: 700 },
  3: { positionCents: 25_000, maxOpen: 4, riskCents: 1_000 },
};

export function stageFor(n: number): RampStage {
  return RAMP[n] ?? RAMP[1];
}
