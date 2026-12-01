// Guardrails: every reason the bot must NOT act. Pure functions, no network, fully tested.
// The rule everywhere: when in doubt, the answer is no.

export interface GuardState {
  enabled: boolean;
  paused: boolean;
  killSwitchTripped: boolean;
  marketOpen: boolean;
  /** Minutes since today's open, or null when unknown. Unknown blocks entries. */
  minutesSinceOpen: number | null;
  /** The bot's own book: starting capital plus its profit and loss. */
  bookEquityCents: number;
  /** The broker account's real equity. Shorting needs this above the floor. */
  accountEquityCents: number;
  weekPnlCents: number;
  openCount: number;
  openNotionalCents: number;
  newTradesToday: number;
}

export interface GuardLimits {
  maxOpen: number;
  maxNewPerDay: number;
  weeklyLossLimitCents: number;
  shortFloorEquityCents: number;
  openDelayMinutes: number;
  allowedSymbols: string[];
  sleeves: Record<string, boolean>;
  /** Positions above this size are refused outright. */
  maxPositionCents: number;
  /** The shorting switch. Off means every short is refused. */
  shortsOn: boolean;
}

export interface EntryRequest {
  symbol: string;
  side: "long" | "short";
  sleeve: string;
  notionalCents: number;
  /** Trading days since the newest price bar used for the signal. 0 = today's or the last close. */
  dataAgeDays: number;
}

export interface Verdict {
  allowed: boolean;
  reasons: string[];
}

export function checkEntry(state: GuardState, limits: GuardLimits, req: EntryRequest): Verdict {
  const no: string[] = [];

  if (!state.enabled) no.push("bot is switched off (BOT_ENABLED)");
  if (state.killSwitchTripped) no.push("kill switch is tripped");
  if (state.paused) no.push("bot is paused");

  if (!state.marketOpen) no.push("market is closed");
  else if (state.minutesSinceOpen === null) no.push("time since the open is unknown");
  else if (state.minutesSinceOpen < limits.openDelayMinutes)
    no.push(`inside the first ${limits.openDelayMinutes} minutes of trading`);

  if (!(req.dataAgeDays >= 0 && req.dataAgeDays <= 1)) no.push("price data is stale");

  if (!limits.allowedSymbols.includes(req.symbol)) no.push(`${req.symbol} is not an allowed symbol`);
  if (limits.sleeves[req.sleeve] !== true) no.push(`sleeve ${req.sleeve} is switched off`);

  if (state.weekPnlCents <= -limits.weeklyLossLimitCents) no.push("weekly loss limit reached");
  if (state.openCount >= limits.maxOpen) no.push(`already at ${limits.maxOpen} open positions`);
  if (state.newTradesToday >= limits.maxNewPerDay) no.push(`already opened ${limits.maxNewPerDay} trades today`);

  if (!(req.notionalCents > 0)) no.push("position size is zero");
  if (req.notionalCents > limits.maxPositionCents) no.push("position is larger than the stage allows");
  if (state.openNotionalCents + req.notionalCents > state.bookEquityCents)
    no.push("would put more than the book's own money in the market");

  if (req.side === "short") {
    if (!limits.shortsOn) no.push("shorting is switched off");
    if (state.accountEquityCents < limits.shortFloorEquityCents) no.push("account equity is under the shorting floor");
  }

  return { allowed: no.length === 0, reasons: no };
}

/** True once the book has fallen far enough below its peak. Stays tripped until a human resets it. */
export function killSwitchShouldTrip(bookEquityCents: number, peakEquityCents: number, drawdownLimitCents: number): boolean {
  return peakEquityCents - bookEquityCents >= drawdownLimitCents;
}

/** Counts weekdays after `from` up to and including `to`. Holidays are ignored, which only makes exits earlier. */
export function tradingDaysHeld(from: Date, to: Date): number {
  let days = 0;
  const d = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate()));
  const end = Date.UTC(to.getUTCFullYear(), to.getUTCMonth(), to.getUTCDate());
  while (d.getTime() < end) {
    d.setUTCDate(d.getUTCDate() + 1);
    const dow = d.getUTCDay();
    if (dow !== 0 && dow !== 6) days++;
  }
  return days;
}

export interface OpenPosition {
  side: "long" | "short";
  stopCents: number;
  targetCents: number;
  openedAt: Date;
}

export type ExitReason = "stop" | "target" | "time";

/** Should this position be closed now? Stop is checked first, so a wild price never counts as a win. */
export function checkExit(pos: OpenPosition, priceCents: number, now: Date, maxHoldDays: number): ExitReason | null {
  if (!(priceCents > 0)) return null; // no price, no decision; the stale-data alert handles this
  if (pos.side === "long") {
    if (priceCents <= pos.stopCents) return "stop";
    if (priceCents >= pos.targetCents) return "target";
  } else {
    if (priceCents >= pos.stopCents) return "stop";
    if (priceCents <= pos.targetCents) return "target";
  }
  if (tradingDaysHeld(pos.openedAt, now) >= maxHoldDays) return "time";
  return null;
}
