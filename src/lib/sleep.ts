/* ------------------------------------------------------------------ *
 * Suggested bedtime — arithmetic on the calendar, no model and no alarm.
 *
 * A night is planned backwards from the morning after it: the usual wake
 * time, or earlier when tomorrow's first commitment needs it, less the sleep
 * you asked for. Reads two days' occurrences and writes nothing, which is
 * why it sits at `plan.ts`' tier.
 * ------------------------------------------------------------------ */

import { bookedBlock, leaveBy, type Gap, type Occurrence } from "./events";
import {
  MINUTES_PER_DAY,
  addDays,
  atMinutes,
  clamp,
  isSameDay,
  minutesOfDay,
  startOfDay,
} from "./time";

/** Four to twelve hours: under four is a nap, over twelve is not a target. */
export const SLEEP_TARGET_MIN = 4 * 60;
export const SLEEP_TARGET_MAX = 12 * 60;
export const SLEEP_TARGET_DEFAULT = 8 * 60;
/** Waking up to walking out. Zero is legal: some mornings are a laptop. */
export const SLEEP_ROUTINE_MAX = 4 * 60;
export const SLEEP_ROUTINE_DEFAULT = 45;

/** The one validator for each stored number; `sane()` and the backup reader both answer through these. */
export function readSleepTarget(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value)
    ? clamp(Math.round(value), SLEEP_TARGET_MIN, SLEEP_TARGET_MAX)
    : SLEEP_TARGET_DEFAULT;
}

export function readSleepRoutine(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value)
    ? clamp(Math.round(value), 0, SLEEP_ROUTINE_MAX)
    : SLEEP_ROUTINE_DEFAULT;
}

/**
 * Before this minute a start belongs to the night before it: a 00:30 event is
 * something keeping you up, not the first thing of the morning, and read as
 * the latter it asks for a bedtime in the afternoon.
 */
const NIGHT_END = 4 * 60;
/** The hour tonight's plan starts being shown on today's face. Before it the
 *  night is not yet a question and the daytime rim stays clean. */
export const SLEEP_EVENING = 18 * 60;

export interface SleepRule {
  /** Minutes of sleep asked for. */
  target: number;
  /** Minutes between waking and leaving. */
  routine: number;
  /** The usual wake time, in minutes since midnight. */
  wake: number;
}

export interface SleepPlan {
  bed: Date;
  wake: Date;
  /** Minutes between the two: the target, unless something ran late. */
  minutes: number;
  /** Whether tomorrow moved the wake time ahead of the usual one. */
  early: boolean;
}

/** The night before a day and the night after it, which is what one face shows. */
export interface SleepNights {
  last: SleepPlan | null;
  tonight: SleepPlan | null;
}

/**
 * The night that follows `day`, from that day's occurrences and the next's.
 *
 * Only what `bookedBlock` counts is a commitment: an all-day event, a free
 * one and a due pip book nothing, so none of them can wake you or keep you
 * up. `null` when something booked runs through the whole night.
 */
export function sleepPlan(
  day: Date,
  tonight: Occurrence[],
  tomorrow: Occurrence[],
  rule: SleepRule,
): SleepPlan | null {
  const usual = atMinutes(addDays(startOfDay(day), 1), rule.wake).getTime();
  let wake = usual;
  for (const occ of tomorrow) {
    if (occ.continuesBefore || occ.startMin < NIGHT_END || !bookedBlock(occ)) continue;
    wake = Math.min(wake, leaveBy(occ) - rule.routine * 60_000);
  }
  let bed = wake - rule.target * 60_000;
  // In start order, so each late event is measured against the bedtime the
  // one before it already pushed.
  const late = [...tonight, ...tomorrow]
    .filter((occ) => bookedBlock(occ))
    .sort((a, b) => a.start.getTime() - b.start.getTime());
  for (const occ of late) {
    if (occ.start.getTime() < wake && occ.end.getTime() > bed) bed = occ.end.getTime();
  }
  if (bed >= wake) return null;
  return {
    bed: new Date(bed),
    wake: new Date(wake),
    minutes: Math.round((wake - bed) / 60_000),
    early: wake < usual,
  };
}

/**
 * What of the two nights falls on `day`'s face, in minutes since its midnight.
 *
 * On today the morning's piece leaves once you are up and tonight's arrives
 * with the evening; any other day shows both, since a day you are planning
 * or looking back on has no "not yet".
 */
export function sleepSpans(day: Date, now: Date, nights: SleepNights): Gap[] {
  const from = startOfDay(day);
  const to = addDays(from, 1);
  const today = isSameDay(day, now);
  const shown: (SleepPlan | null)[] = [
    !today || (nights.last !== null && now < nights.last.wake) ? nights.last : null,
    !today || minutesOfDay(now) >= SLEEP_EVENING ? nights.tonight : null,
  ];
  const spans: Gap[] = [];
  for (const plan of shown) {
    if (!plan || plan.bed >= to || plan.wake <= from) continue;
    spans.push({
      // `minutesOfDay`, not elapsed milliseconds: a day is not always 1440 minutes long.
      start: plan.bed <= from ? 0 : minutesOfDay(plan.bed),
      end: plan.wake >= to ? MINUTES_PER_DAY : minutesOfDay(plan.wake),
    });
  }
  return spans;
}

/** The night `now` is in or coming up to, or `null` during the day. */
export function sleepNow(now: Date, nights: SleepNights): SleepPlan | null {
  if (nights.last && now < nights.last.wake) return nights.last;
  return minutesOfDay(now) >= SLEEP_EVENING ? nights.tonight : null;
}
