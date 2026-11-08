/* ------------------------------------------------------------------ *
 * The dial's corners: five small answers, one function each.
 *
 * Everything here reads the day through the paths that already exist —
 * `occurrencesOn` for events, `compareTasks` and `taskState` for deadlines,
 * `sunTimes` for the light — so a corner can never disagree with the ring it
 * sits inside. Nothing in this file touches storage, the DOM or a colour it
 * did not get from `colorOf`.
 * ------------------------------------------------------------------ */

import { addDays, atMinutes, minutesOfDay, startOfDay } from "./time";
import { colorOf, occurrencesOn, type CalEvent, type Calendar, type Occurrence } from "./events";
import { compareTasks, taskState, type Task } from "./tasks";
import { sunTimes, type Place } from "./sun";

/* -------------------------------- countdown ------------------------------- */

/** What the countdown counts to. Owned here because this is the module that
 *  reads it; `store.ts` re-exports it so the settings vocabulary stays one
 *  import. */
export const COUNTDOWN_TARGETS = ["event", "deadline"] as const;
export type CountdownTo = (typeof COUNTDOWN_TARGETS)[number];

export function readCountdownTo(value: unknown): CountdownTo {
  return COUNTDOWN_TARGETS.includes(value as CountdownTo) ? (value as CountdownTo) : "event";
}

/**
 * How far ahead the countdown is willing to look. A month is the point past
 * which "in 47 days" stops being a countdown and becomes a date, and it
 * bounds the walk: each day is one `occurrencesOn` call.
 */
export const COUNTDOWN_DAYS = 30;

export interface Countdown {
  title: string;
  at: Date;
  color: string;
  /** `starts` and `ends` are an event's two edges; `due` is a deadline. */
  kind: "starts" | "ends" | "due";
}

/**
 * The next edge worth printing. For `event` that is the soonest timed
 * occurrence still to start — except while something is running and finishes
 * first, when the honest number is how long this goes on for rather than how
 * long until the next one.
 *
 * All-day occurrences are left out on purpose: a countdown to a day has no
 * minute in it, and the corner is a clock.
 */
export function nextCountdown(
  events: CalEvent[],
  calendars: Calendar[],
  tasks: Task[],
  now: Date,
  to: CountdownTo,
): Countdown | null {
  if (to === "deadline") {
    const hidden = new Set(calendars.filter((c) => !c.visible).map((c) => c.id));
    const due = tasks
      .filter((task) => !task.done && !hidden.has(task.calendarId) && task.due > now.getTime())
      .sort(compareTasks)[0];
    // A task carries `color` and `calendarId` like an event, which is how
    // `taskOccurrences` colours its pips; chrome never reads either directly.
    return due
      ? { title: due.title, at: new Date(due.due), color: colorOf(due, calendars), kind: "due" }
      : null;
  }

  const today = startOfDay(now);
  const instant = now.getTime();
  let next: Occurrence | null = null;
  let running: Occurrence | null = null;
  for (let i = 0; i <= COUNTDOWN_DAYS && !next; i++) {
    // Sorted by start, so the first occurrence past `now` on the first day
    // that has one is the soonest there is.
    for (const occ of occurrencesOn(events, calendars, addDays(today, i))) {
      if (occ.event.allDay) continue;
      if (occ.start.getTime() > instant) {
        next = occ;
        break;
      }
      if (occ.end.getTime() > instant && (!running || occ.end < running.end)) running = occ;
    }
  }

  if (running && (!next || running.end.getTime() < next.start.getTime())) {
    return {
      title: running.event.title,
      at: running.end,
      color: colorOf(running.event, calendars),
      kind: "ends",
    };
  }
  return next
    ? {
        title: next.event.title,
        at: next.start,
        color: colorOf(next.event, calendars),
        kind: "starts",
      }
    : null;
}

/* -------------------------------- due tasks ------------------------------- */

/**
 * What is owed, counted the way the sidebar groups it: `taskState` decides
 * what overdue means (an all-day deadline the day after, a timed one the
 * minute it passes), so a corner and a list cannot disagree about a task.
 * `today` is what is still to come today, which is why nothing overdue is
 * counted twice.
 */
export function dueSummary(
  tasks: Task[],
  now: Date,
): { overdue: number; today: number; top: Task | null } {
  const open = tasks.filter((task) => !task.done);
  const dayStart = startOfDay(now).getTime();
  const dayEnd = addDays(startOfDay(now), 1).getTime();
  let overdue = 0;
  let today = 0;
  for (const task of open) {
    if (taskState(task, now) === "overdue") {
      overdue += 1;
      continue;
    }
    if (task.due >= dayStart && task.due < dayEnd) today += 1;
  }
  return { overdue, today, top: [...open].sort(compareTasks)[0] ?? null };
}

/* --------------------------------- streak --------------------------------- */

/**
 * The longest a streak is allowed to be counted back, in days. A year and a
 * day: past that the number is a biography rather than a habit, and the walk
 * is one `occurrencesOn` call per day.
 */
export const STREAK_CAP = 366;

/**
 * Consecutive days ending today with something on `calendarId`. Today not
 * having one yet does not break it — a run counted from yesterday is what
 * somebody who has not been for their walk is owed at breakfast.
 *
 * Visibility is deliberately not consulted: hiding a calendar is about what
 * the dial draws, and the streak was pointed at this calendar by name.
 */
export function streakDays(
  events: CalEvent[],
  calendars: Calendar[],
  calendarId: string,
  today: Date,
): number {
  const calendar = calendars.find((c) => c.id === calendarId);
  if (!calendar) return 0;
  const own = events.filter((event) => event.calendarId === calendarId);
  if (!own.length) return 0;
  const counted = [{ ...calendar, visible: true }];
  const has = (day: Date) => occurrencesOn(own, counted, day).length > 0;

  let cursor = startOfDay(today);
  if (!has(cursor)) {
    cursor = addDays(cursor, -1);
    if (!has(cursor)) return 0;
  }
  let days = 0;
  while (days < STREAK_CAP && has(cursor)) {
    days += 1;
    cursor = addDays(cursor, -1);
  }
  return days;
}

/* ------------------------------- light left ------------------------------- */

export type LightLeft =
  | { kind: "day"; minutes: number; sunset: Date }
  | { kind: "night"; sunrise: Date | null }
  | { kind: "polar-day" }
  | { kind: "polar-night" };

/**
 * How much daylight is left, or how long until it comes back. The polar
 * cases are their own answers rather than a very large number: in June in
 * Tromsø "19h 42m of light left" is a lie about what the day is.
 */
export function lightLeft(now: Date, place: Place): LightLeft {
  const sun = sunTimes(now, place);
  if (sun.polar === "day") return { kind: "polar-day" };
  if (sun.polar === "night") return { kind: "polar-night" };

  const minute = minutesOfDay(now);
  const { sunrise, sunset } = sun;
  if (sunrise !== null && sunset !== null && minute >= sunrise && minute < sunset) {
    return { kind: "day", minutes: Math.round(sunset - minute), sunset: atMinutes(now, sunset) };
  }
  // Before this morning's sunrise the next one is today's; after sunset it is
  // tomorrow's, and tomorrow is asked rather than assumed to be 1440 minutes
  // away — a clock change moves sunrise on the dial by an hour.
  if (sunrise !== null && minute < sunrise) {
    return { kind: "night", sunrise: atMinutes(now, sunrise) };
  }
  const tomorrow = addDays(startOfDay(now), 1);
  const next = sunTimes(tomorrow, place).sunrise;
  return { kind: "night", sunrise: next === null ? null : atMinutes(tomorrow, next) };
}
