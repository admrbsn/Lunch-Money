// The on/off switches, in one place.
//
// 1. BOT_ENABLED (config): master switch. Off by default, so a deploy does nothing until turned on.
// 2. paused (database): the dashboard's Pause button. A quick runtime stop.
// 3. kill switch (database): trips itself on a big drawdown and stays tripped until a human resets it.
// 4. MODE + ALLOW_LIVE (config): real money needs both set. Anything else is paper.

export interface SwitchEnv {
  BOT_ENABLED?: string;
  MODE?: string;
  ALLOW_LIVE?: string;
}

export const botEnabled = (env: SwitchEnv): boolean => String(env.BOT_ENABLED).toLowerCase() === "true";

export const liveTrading = (env: SwitchEnv): boolean =>
  String(env.MODE) === "live" && String(env.ALLOW_LIVE).toLowerCase() === "true";

export type BotStatus = "off" | "kill_switch" | "paused" | "running";

export function botStatus(env: SwitchEnv, settings: Record<string, unknown>): BotStatus {
  if (!botEnabled(env)) return "off";
  if (settings.kill_switch_tripped === true) return "kill_switch";
  if (settings.paused === true) return "paused";
  return "running";
}
