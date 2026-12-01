// US Eastern time helpers. The market runs on Eastern time, the Worker runs on UTC.
import { easternOffsetHours } from "./intraday";

export interface EasternNow {
  /** YYYY-MM-DD in Eastern time. */
  date: string;
  /** Minutes since midnight, Eastern. */
  minutes: number;
  /** Minutes since the 9:30 AM open (negative before it). */
  sinceOpen: number;
}

export function eastern(ms: number): EasternNow {
  const local = new Date(ms + easternOffsetHours(ms) * 3_600_000);
  const minutes = local.getUTCHours() * 60 + local.getUTCMinutes();
  return { date: local.toISOString().slice(0, 10), minutes, sinceOpen: minutes - 570 };
}

/** The UTC instant at which the given Eastern day began. */
export function easternDayStart(ms: number): Date {
  const { date } = eastern(ms);
  return new Date(Date.parse(`${date}T00:00:00Z`) - easternOffsetHours(ms) * 3_600_000);
}

/** The UTC instant at which this Eastern week's Monday began. */
export function easternWeekStart(ms: number): Date {
  const start = easternDayStart(ms);
  const dow = new Date(Date.parse(`${eastern(ms).date}T12:00:00Z`)).getUTCDay(); // 0 = Sunday
  return new Date(start.getTime() - ((dow + 6) % 7) * 86_400_000);
}
