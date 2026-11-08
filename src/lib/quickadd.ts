/* ------------------------------------------------------------------ *
 * One typed line → one event.
 *
 * The palette's parsers used to live inside `CommandPalette.tsx`, one per
 * question it could answer: a whole query is a date (jump), or a whole query
 * is a duration (find free time). Quick-add asks a third question — *this
 * sentence is an event* — and a sentence is not one of those forms, it is
 * several of them with a name in front.
 *
 * So they live here, whole-phrase matchers as before, plus a scanner that
 * peels them off the end of a sentence: `parseQuickAdd` reads right to left,
 * because the title is the only free-text field and it is always the prefix.
 * Anything a matcher claims is not the title; whatever is left is.
 *
 * Pure, and local-time throughout — the only date it ever builds is one the
 * user is looking at.
 * ------------------------------------------------------------------ */

import { fuzzyScore } from "@/lib/fuzzy";
import { REPEAT_LABELS, repeatUnit, type Repeat, type WeekdayRule } from "@/lib/recur";
import { ESTIMATE_MAX, type Task } from "@/lib/tasks";
import {
  MINUTES_PER_DAY,
  MONTHS,
  WEEKDAYS,
  addDays,
  atMinutes,
  daysBetween,
  daysInMonth,
  isSameDay,
  minutesOfDay,
  parseClock,
  snap,
  startOfDay,
} from "@/lib/time";

const WEEKDAYS_LOWER = WEEKDAYS.map((w) => w.toLowerCase());
const MONTHS_LOWER = MONTHS.map((m) => m.toLowerCase());

/** What a bare "free" means. */
const DEFAULT_SLOT = 30;

/**
 * An event that names a start and nothing else. The same hour `ics.ts` gives a
 * VEVENT with no DTEND, and the same hour ⌘N opens with — one default, or two
 * ways of adding an event disagree about what an event is.
 */
export const DEFAULT_DURATION = 60;

/**
 * The shortest event this app will make. Shared by the editor's own clamp and
 * by the default-duration setting, which must not be able to name a length
 * the editor would refuse.
 */
export const MIN_DURATION = 5;

/** The longest a date phrase gets: `in 3 days`. */
const DATE_WORDS = 3;

/** The longest a repeat phrase gets: `every other week`, `every 2 weeks`. */
const REPEAT_WORDS = 3;

/** The longest an offset phrase gets: `in 2h 45m`, `in 2 hours`. */
const OFFSET_WORDS = 3;

/**
 * A preposition left dangling by the token it introduced — `lunch at 1pm`,
 * `run for 40m`. Only ever stripped from the very end of what is left, so a
 * title that happens to contain one keeps it. `to` is deliberately absent: it
 * appears in titles far more often than in times ("go to gym"), which is why a
 * range is written with a dash.
 */
const FILLER = new Set(["at", "on", "from", "for", "@"]);

/**
 * The word that makes a line a task: `report due fri`, `taxes by 15 apr 5pm`.
 * It counts only directly in front of the deadline it introduces, so `drop by
 * the office 3pm` stays an event and `push lunch by 30m` (a length, not a
 * deadline) is left to the verb grammar.
 */
const TASK_MARKERS = new Set(["due", "by"]);

/** `!` high, `!!` urgent: the task card's three ranks, minus the default. */
function parsePriority(raw: string): 1 | 2 | null {
  return raw === "!" ? 1 : raw === "!!" ? 2 : null;
}

/**
 * `in 2h`, `in 90m`, `in an hour`, `now` — minutes from *this moment*, rather
 * than a length. The word `in` is the whole switch: `dinner 2h` is a two-hour
 * dinner and `dinner in 2h` is a dinner two hours from now, and the only thing
 * telling them apart is that preposition. Which is also why `in` is not in
 * `FILLER`: swept up as a connector it would leave the length reading in place,
 * quietly wrong, with the word gone from the title that was hiding it.
 *
 * Everything after `in` is the offset, greedily — `in 1h 30m` is ninety minutes
 * from now and must never be read as "in an hour, lasting thirty minutes". A
 * length beside an offset goes in front of the name: `45min dinner in 1h`.
 */
function parseOffset(raw: string): number | null {
  const query = raw.trim().toLowerCase();
  if (query === "now") return 0;

  const relative = /^in\s+(.+)$/.exec(query);
  if (!relative) return null;

  // `in an hour` is how people say `in 1h`, and an article is the only word
  // between the two.
  const minutes = parseDurationToken(relative[1].replace(/^an?\s+/, "1 "));
  return minutes !== null && minutes > 0 ? minutes : null;
}

/**
 * Resolves free-text into a date, relative to `reference` (the day the
 * palette was opened on). Order matters: literal words first, then
 * unambiguous structured formats, then the loosest one (a bare number).
 */
export function parseDate(raw: string, reference: Date): Date | null {
  const query = raw.trim().toLowerCase();
  if (!query) return null;

  const base = startOfDay(reference);

  if (query === "today") return base;
  if (query === "tomorrow") return addDays(base, 1);
  if (query === "yesterday") return addDays(base, -1);

  const weekdayIndex = WEEKDAYS_LOWER.findIndex((w) => w === query || w.slice(0, 3) === query);
  if (weekdayIndex !== -1) {
    const delta = (weekdayIndex - base.getDay() + 7) % 7 || 7;
    return addDays(base, delta);
  }

  // The past-facing twin, and it exists for the copy verb: every other form
  // here resolves forward (a jump is usually a plan), but "copy a day here"
  // almost always names one already lived — "same as last tuesday" was the
  // feature's own sentence and had no spelling. On the weekday itself it
  // means a week ago, as the bare form's `|| 7` means a week ahead.
  const lastWeekday = /^last\s+([a-z]+)$/.exec(query);
  if (lastWeekday) {
    const idx = WEEKDAYS_LOWER.findIndex(
      (w) => w === lastWeekday[1] || w.slice(0, 3) === lastWeekday[1],
    );
    if (idx !== -1) {
      const delta = (base.getDay() - idx + 7) % 7 || 7;
      return addDays(base, -delta);
    }
  }

  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(query);
  if (iso) {
    const year = Number(iso[1]);
    const month = Number(iso[2]) - 1;
    const dom = Number(iso[3]);
    if (month >= 0 && month < 12 && dom >= 1 && dom <= daysInMonth(year, month)) {
      return new Date(year, month, dom);
    }
    return null;
  }

  /**
   * A bare month-day names the *nearest* one, past or future — never
   * forward-only. "aug 21" typed on the 22nd means yesterday, not a day a
   * year out (measured on a user, twice); "jan 3" typed in August still
   * rolls forward, four and a half months beating seven back. A tie goes
   * forward — a jump is usually a plan. Validity is asked per candidate
   * year, so "feb 29" resolves only where a 29th exists.
   */
  const resolveMonthDay = (monthStr: string, domStr: string): Date | null => {
    const monthIndex = MONTHS_LOWER.findIndex((m) => m === monthStr || m.slice(0, 3) === monthStr);
    const dom = Number(domStr);
    if (monthIndex === -1 || dom < 1) return null;
    const year = reference.getFullYear();
    let best: Date | null = null;
    for (const y of [year - 1, year, year + 1]) {
      if (dom > daysInMonth(y, monthIndex)) continue;
      const candidate = new Date(y, monthIndex, dom);
      if (best === null) {
        best = candidate;
        continue;
      }
      const kept = Math.abs(best.getTime() - base.getTime());
      const offered = Math.abs(candidate.getTime() - base.getTime());
      if (offered < kept || (offered === kept && candidate.getTime() > base.getTime())) {
        best = candidate;
      }
    }
    return best;
  };

  const monthDay = /^([a-z]+)\s+(\d{1,2})$/.exec(query);
  if (monthDay) {
    const resolved = resolveMonthDay(monthDay[1], monthDay[2]);
    if (resolved) return resolved;
  }

  const dayMonth = /^(\d{1,2})\s+([a-z]+)$/.exec(query);
  if (dayMonth) {
    const resolved = resolveMonthDay(dayMonth[2], dayMonth[1]);
    if (resolved) return resolved;
  }

  const relative = /^([+-])(\d+)$/.exec(query);
  if (relative) {
    return addDays(base, Number(relative[2]) * (relative[1] === "-" ? -1 : 1));
  }

  const inDays = /^in\s+(\d+)\s+days?$/.exec(query);
  if (inDays) return addDays(base, Number(inDays[1]));

  const bareDay = /^(\d{1,2})$/.exec(query);
  if (bareDay) {
    const dom = Number(bareDay[1]);
    if (dom < 1 || dom > 31) return null;
    let year = reference.getFullYear();
    let month = reference.getMonth();
    if (dom > daysInMonth(year, month)) return null;
    let candidate = new Date(year, month, dom);
    if (candidate.getTime() < base.getTime()) {
      month += 1;
      if (month > 11) {
        month = 0;
        year += 1;
      }
      if (dom > daysInMonth(year, month)) return null;
      candidate = new Date(year, month, dom);
    }
    return candidate;
  }

  return null;
}

/** A length of time, unit required: `45m`, `1h`, `1h30`, `2h 15m`, `90min`. */
export function parseDurationToken(raw: string): number | null {
  const query = raw.trim().toLowerCase();
  if (!query) return null;

  const hours = /^(\d{1,2})\s*(?:h|hr|hrs|hour|hours)\s*(\d{1,2})?\s*(?:m|min|mins)?$/.exec(query);
  if (hours) return Number(hours[1]) * 60 + Number(hours[2] ?? 0);

  const minutes = /^(\d{1,3})\s*(?:m|min|mins|minute|minutes)$/.exec(query);
  if (minutes) return Number(minutes[1]);

  return null;
}

/**
 * A slot for the free-time search. Looser than `parseDurationToken` at one end
 * and stricter at the other: it takes the word `free` on its own, and it is
 * the only form in which a bare number means minutes — everywhere else a bare
 * number is a day of the month or an hour.
 */
export function parseSlot(raw: string): number | null {
  const query = raw.trim().toLowerCase();
  if (!query) return null;
  if (query === "free") return DEFAULT_SLOT;

  const bare = /^free\s+(\d{1,3})$/.exec(query);
  if (bare) return Number(bare[1]);

  return parseDurationToken(query.replace(/^free\s*/, ""));
}

/** A start, and an end when the phrase named one. */
interface Span {
  startMin: number;
  /** `null` when only an instant was given — the caller decides how long. */
  endMin: number | null;
}

/**
 * `9`, `1pm`, `13:15`, `1045`, or a range of two of those joined by a dash.
 * Times without a meridiem read on the twenty-four hour clock, exactly as
 * `parseClock` does in the editor: one parser, one meaning, whatever the face
 * happens to be called.
 */
function parseSpan(token: string): Span | null {
  const range = /^(.+?)[-–—](.+)$/.exec(token);
  if (range) {
    const from = parseClock(range[1]);
    const to = parseClock(range[2]);
    if (from === null || to === null) return null;
    // `22:00-01:00` is a night, not a mistake: an end at or before the start is
    // tomorrow's, and a span past 1440 is exactly how the dial already draws
    // an event through midnight.
    return { startMin: from, endMin: to > from ? to : to + MINUTES_PER_DAY };
  }

  const at = parseClock(token);
  return at === null ? null : { startMin: at, endMin: null };
}

/* -------------------------------- repetition ------------------------------- */

/**
 * The recurrence a sentence can name. Frequency, interval and weekdays only —
 * everything the editor's own controls can spell, and nothing it cannot, so a
 * rule typed here is a rule you can still edit afterwards. An end date is
 * deliberately absent: `until` would have to eat a second date out of the same
 * line, and one line cannot say which of the two dates it names is the last.
 */
export interface RepeatSpec {
  repeat: Repeat;
  interval: number;
  byDay: WeekdayRule[];
}

/** Both spellings of every weekday, as `Date.getDay()` numbers. */
const WEEKDAY_NUMBERS = new Map<string, number>(
  WEEKDAYS_LOWER.flatMap((name, index) => [
    [name, index] as const,
    [name.slice(0, 3), index] as const,
  ]),
);

/** A frequency named on its own. `fortnightly` is a weekly with an interval. */
const FREQUENCY_WORDS: Record<string, RepeatSpec> = {
  hourly: { repeat: "hourly", interval: 1, byDay: [] },
  daily: { repeat: "daily", interval: 1, byDay: [] },
  weekly: { repeat: "weekly", interval: 1, byDay: [] },
  biweekly: { repeat: "weekly", interval: 2, byDay: [] },
  fortnightly: { repeat: "weekly", interval: 2, byDay: [] },
  monthly: { repeat: "monthly", interval: 1, byDay: [] },
  yearly: { repeat: "yearly", interval: 1, byDay: [] },
  annually: { repeat: "yearly", interval: 1, byDay: [] },
};

/** The unit `every …` counts in. */
const UNIT_WORDS: Record<string, Repeat> = {
  hour: "hourly",
  hours: "hourly",
  day: "daily",
  days: "daily",
  week: "weekly",
  weeks: "weekly",
  month: "monthly",
  months: "monthly",
  year: "yearly",
  years: "yearly",
};

const WORKING_WEEK = [1, 2, 3, 4, 5];
const WEEKEND = [6, 0];

const weekdays = (days: number[], interval = 1): RepeatSpec => ({
  repeat: "weekly",
  interval,
  byDay: days.map((day) => ({ day, nth: 0 })),
});

/**
 * `daily`, `every 2 weeks`, `every other friday`, `weekdays`, `every mon/wed`.
 *
 * A repeat always carries a word of its own — `daily`, or `every` in front of
 * the unit. A bare weekday stays a *date*, because `party friday` is one party
 * and reading it as fifty-two would be the worst mistake this parser could
 * make.
 */
export function parseRepeat(raw: string): RepeatSpec | null {
  const query = raw.trim().toLowerCase();
  if (!query) return null;

  const named = FREQUENCY_WORDS[query];
  if (named) return named;
  if (query === "weekdays") return weekdays(WORKING_WEEK);
  if (query === "weekends") return weekdays(WEEKEND);

  const every = /^every\s+(.+)$/.exec(query);
  if (!every) return null;
  const rest = every[1];

  if (rest === "weekday" || rest === "weekdays") return weekdays(WORKING_WEEK);
  if (rest === "weekend" || rest === "weekends") return weekdays(WEEKEND);

  // `every other week` and `every 2 weeks` are the same rule twice over, and
  // both also take a weekday: `every other friday`.
  const repeated = /^(other|\d{1,2})\s+(.+)$/.exec(rest);
  if (repeated) {
    const interval = repeated[1] === "other" ? 2 : Number(repeated[1]);
    if (interval < 1) return null;
    const unit = UNIT_WORDS[repeated[2]];
    if (unit) return { repeat: unit, interval, byDay: [] };
    const day = WEEKDAY_NUMBERS.get(repeated[2]);
    return day === undefined ? null : weekdays([day], interval);
  }

  const unit = UNIT_WORDS[rest];
  if (unit) return { repeat: unit, interval: 1, byDay: [] };

  // `every mon`, `every mon/wed/fri`, `every mon, wed`.
  const days: number[] = [];
  for (const name of rest.split(/[,/]/)) {
    const day = WEEKDAY_NUMBERS.get(name.trim());
    if (day === undefined) return null;
    days.push(day);
  }
  return days.length > 0 ? weekdays(days) : null;
}

/** A rule as one short phrase, for the row that offers to create it. */
export function repeatPhrase(spec: RepeatSpec): string {
  const days = spec.byDay.map((w) => w.day);

  if (days.length > 0) {
    const same = (set: number[]) =>
      days.length === set.length && set.every((day) => days.includes(day));
    const short = days.map((day) => WEEKDAYS[day].slice(0, 3)).join(", ");
    // "Every 2 weeks on Fri" rather than "Every 2 Fri": the interval counts
    // weeks whatever the weekday list says.
    if (spec.interval > 1) return `Every ${spec.interval} weeks on ${short}`;
    // The two sets have names of their own, and "Every weekdays" is not English.
    if (same(WORKING_WEEK)) return "Weekdays";
    if (same(WEEKEND)) return "Weekends";
    return `Every ${short}`;
  }

  return spec.interval === 1
    ? REPEAT_LABELS[spec.repeat]
    : `Every ${spec.interval} ${repeatUnit(spec.repeat, spec.interval)}`;
}

/**
 * The hour a draft opens on when nothing said one: the next quarter hour on
 * today, a plausible working hour on any other day — a draft that opens at
 * 00:00 is never right. Pulled back so the span still ends inside the day.
 *
 * It lives beside the parser rather than in the shell because quick-add has to
 * *print* the hour it is about to use, before you press Enter; ⌘N and the
 * palette must therefore agree on it, and there is one copy to agree with.
 */
export function defaultStart(on: Date, durationMin: number, now = new Date()): number {
  const start = isSameDay(on, now) ? snap(minutesOfDay(now) + 7.5, 15) : 9 * 60;
  return Math.min(start, Math.max(0, MINUTES_PER_DAY - durationMin));
}

/** An event, as a sentence resolved it. Minutes since local midnight of `day`. */
export interface QuickAdd {
  kind: "event";
  title: string;
  /** Local midnight of the day it lands on. */
  day: Date;
  startMin: number;
  /** May run past `MINUTES_PER_DAY` — an event through midnight ends tomorrow. */
  endMin: number;
  /** The rule `draftEvent` will apply, resolved early so the row can say so. */
  allDay: boolean;
  /** `null` when the line named no repetition — most lines do not. */
  repeat: RepeatSpec | null;
}

/** A task, as a sentence resolved it: a deadline, and what a `Task` needs besides. */
export interface QuickTask {
  kind: "task";
  title: string;
  /** Local midnight of the due day. */
  day: Date;
  /** Minutes since that midnight, or `null` for a day with no time on it. */
  dueMin: number | null;
  /** Any length the line named: a task has no span, so a length is a guess at the work. */
  estimate: number | null;
  priority: 0 | 1 | 2;
}

/**
 * `lunch tomorrow 1pm 45m` → an event; `report due fri 5pm 2h !` → a task.
 * `null` when the line is neither.
 *
 * The rules that earn their keep here:
 *
 * - **Something other than a title must be named.** A bare word is a search,
 *   and the palette already answers that; offering to create an event from
 *   every keystroke would put a row under every query in the app.
 * - **Nothing is invented.** A day with no time is an all-day event, because
 *   that is what was said. A duration names a length but not a start, and
 *   there `defaultStart` already has the app's answer.
 * - **A rule moves the first instance onto a day it generates.** `gym every
 *   monday` created on a Wednesday must not be an event whose own rule skips
 *   the day it was made on — it would vanish off the face as you saved it.
 * - **An offset names a clock; a date still names the day.** `dinner tomorrow
 *   in 2h` is tomorrow at this time plus two hours, because the sentence says
 *   both and each is answering a different question.
 * - **`due` or `by` in front of the deadline makes it a task.** Everything else
 *   reads as it would for an event, except that a length becomes the estimate
 *   and `!`/`!!` the priority. A line asking a task for what the model cannot
 *   hold (a repeat, a range, an estimate past a day) is refused, not trimmed.
 */
export function parseQuickAdd(
  input: string,
  reference: Date,
  now = new Date(),
  /** What a line that named a time but no length is worth. The app passes
   *  `settings.defaultDuration`; the constant is what that setting starts at,
   *  and what this answers with when nobody says otherwise. */
  fallbackDuration = DEFAULT_DURATION,
): QuickAdd | QuickTask | null {
  // A hyphen is joined only between two digits, so `13:15 - 14:00` is one
  // token while `one-on-one` and `check - in` are left alone.
  const tokens = input
    .trim()
    .replace(/(\d)\s*[-–—]\s*(\d)/g, "$1-$2")
    .split(/\s+/)
    .filter(Boolean);
  if (tokens.length === 0) return null;

  /** Everything not yet claimed ends at `end`; the title is what is left. */
  let end = tokens.length;
  const phrase = (from: number, to: number) => tokens.slice(from, to).join(" ");

  /**
   * The longest trailing 1…`words` phrase `read` accepts, consumed. Longest
   * first, so `1h 30m` beats `30m` and `12 sep` beats `sep`.
   */
  function claim<T>(words: number, read: (value: string) => T | null): T | null {
    for (let n = Math.min(words, end); n >= 1; n--) {
      const value = read(phrase(end - n, end));
      if (value !== null) {
        end -= n;
        while (end > 0 && FILLER.has(tokens[end - 1].toLowerCase())) end -= 1;
        return value;
      }
    }
    return null;
  }

  /** Asked after each deadline phrase: does the word in front make it a task? */
  function marked() {
    if (task || end === 0 || !TASK_MARKERS.has(tokens[end - 1].toLowerCase())) return;
    task = true;
    end -= 1;
    while (end > 0 && FILLER.has(tokens[end - 1].toLowerCase())) end -= 1;
  }

  let day = startOfDay(reference);
  let dated = false;
  let span: Span | null = null;
  let duration: number | null = null;
  let repeat: RepeatSpec | null = null;
  let offset: number | null = null;
  let task = false;
  let priority: 0 | 1 | 2 = 0;
  // Only a line that could be a task gives up a `!`; anywhere else it is text.
  const taskish = tokens.some((token) => TASK_MARKERS.has(token.toLowerCase()));

  while (end > 0) {
    if (taskish && priority === 0) {
      const value = claim(1, parsePriority);
      if (value !== null) {
        priority = value;
        continue;
      }
    }

    // Offsets before durations, for the same reason and in the same breath:
    // `in 2h` has to be claimed whole, or the duration matcher takes the `2h`
    // out from under it and leaves `in` stranded in the title.
    if (offset === null && span === null) {
      const value = claim(OFFSET_WORDS, parseOffset);
      if (value !== null) {
        offset = value;
        marked();
        continue;
      }
    }
    // Repetition before the date, because `every friday` ends in a weekday and
    // a date matcher would take it for one — leaving `every` in the title and
    // an event that happens once.
    if (repeat === null) {
      const value = claim(REPEAT_WORDS, parseRepeat);
      if (value !== null) {
        repeat = value;
        continue;
      }
    }
    // Duration before time: `1h30` is ninety minutes, and `130` is half past
    // one — the same digits, and only the unit tells them apart.
    if (duration === null) {
      const value = claim(2, (p) => {
        const minutes = parseDurationToken(p);
        return minutes !== null && minutes > 0 ? minutes : null;
      });
      if (value !== null) {
        duration = value;
        continue;
      }
    }
    if (span === null) {
      const value = claim(2, parseSpan);
      if (value !== null) {
        span = value;
        marked();
        continue;
      }
    }
    // Date last, so a bare number in a sentence is an hour rather than a day
    // of the month: the title already said what this is, and `14` reads as a
    // time beside it. A day of the month still has `14 sep` and `2026-09-14`.
    if (!dated) {
      const value = claim(DATE_WORDS, (p) => parseDate(p, reference));
      if (value !== null) {
        day = startOfDay(value);
        dated = true;
        marked();
        continue;
      }
    }
    break;
  }

  // A length in front of the name — `45min dinner`, and the only way to say a
  // length *and* an offset in one line, since everything after `in` belongs to
  // the offset. Claimed from the left, after the right-to-left pass, so a
  // trailing length still wins and a title is never left empty.
  if (duration === null) {
    for (let words = Math.min(2, end - 1); words >= 1; words--) {
      const minutes = parseDurationToken(phrase(0, words));
      if (minutes !== null && minutes > 0) {
        duration = minutes;
        tokens.splice(0, words);
        end -= words;
        break;
      }
    }
  }

  const title = phrase(0, end).trim();
  if (!title) return null;
  if (!dated && span === null && duration === null && repeat === null && offset === null) {
    return null;
  }
  // `!` was claimed on the chance of a task; on an event it would be lost text.
  if (priority > 0 && !task) return null;

  // An offset is measured from now, so it also decides the day — but only when
  // the line did not name one. `dinner tomorrow in 2h` keeps tomorrow and takes
  // the clock, which is what the words say: one names a day, the other an hour.
  const fromNow = offset === null ? null : snap(minutesOfDay(now) + offset, 15);
  if (fromNow !== null && !dated) {
    day = addDays(startOfDay(now), Math.floor(fromNow / MINUTES_PER_DAY));
  }

  if (task) {
    if (repeat !== null || (span !== null && span.endMin !== null)) return null;
    if (duration !== null && duration > ESTIMATE_MAX) return null;
    return {
      kind: "task",
      title,
      day,
      dueMin: span ? span.startMin : fromNow === null ? null : fromNow % MINUTES_PER_DAY,
      estimate: duration,
      priority,
    };
  }

  if (!dated && repeat && repeat.byDay.length > 0) {
    const wanted = new Set(repeat.byDay.map((w) => w.day));
    for (let step = 0; step < 7 && !wanted.has(day.getDay()); step++) day = addDays(day, 1);
  }

  let startMin: number;
  let endMin: number;
  if (span) {
    startMin = span.startMin;
    // A range that named both ends wins over a duration: `1pm-2pm 30m` is an
    // hour with a redundant word in it, not half an hour.
    endMin = span.endMin ?? startMin + (duration ?? fallbackDuration);
  } else if (fromNow !== null) {
    startMin = fromNow % MINUTES_PER_DAY;
    endMin = startMin + (duration ?? fallbackDuration);
  } else if (duration !== null) {
    startMin = defaultStart(day, duration, now);
    endMin = startMin + duration;
  } else {
    startMin = 0;
    endMin = MINUTES_PER_DAY;
  }

  return {
    kind: "event",
    title,
    day,
    startMin,
    endMin,
    allDay: endMin - startMin >= MINUTES_PER_DAY,
    repeat,
  };
}

/**
 * The task a parsed line describes, filed on `calendarId`. One mapping for the
 * palette and the MCP tool, so a typed task means the same thing in both.
 */
export function quickTaskDraft(
  spec: QuickTask,
  calendarId: string,
): Omit<Task, "id" | "updatedAt"> {
  return {
    title: spec.title,
    notes: "",
    calendarId,
    listId: "",
    icon: "",
    color: "",
    due: (spec.dueMin === null ? spec.day : atMinutes(spec.day, spec.dueMin)).getTime(),
    dueAllDay: spec.dueMin === null,
    estimate: spec.estimate,
    priority: spec.priority,
    plans: [],
    done: false,
  };
}

/* ---------------------------------- verbs ---------------------------------- */

/**
 * A candidate for a verb's target: one event as the surface asking already has
 * it. Not a `CalEvent`, for the reason `fuzzyScore` takes two strings — this
 * file sits beside `events.ts` rather than above it, and the seven fields
 * below are everything a verb reads.
 */
export interface EditTarget {
  id: string;
  title: string;
  /** Epoch ms, `end` exclusive, as everywhere. */
  start: number;
  end: number;
  allDay: boolean;
  /** The rule generates more than its seed, so the scope question comes first. */
  repeating: boolean;
  /** Mirrored from a subscription, so a verb refuses it rather than writing. */
  readOnly: boolean;
}

/** `move` puts an event somewhere; `push` and `pull` shift it by a length. */
export type EditVerb = "move" | "push" | "pull";

/** One edit to one event, resolved from one line. */
export interface QuickEdit {
  verb: EditVerb;
  target: EditTarget;
  /** Where the edit lands, epoch ms, so a row can print it before Enter. */
  start: number;
  end: number;
  /** The shift, in minutes: the two numbers a drag on the arc already hands
   *  the shell, so a typed verb and a dragged one commit through one seam. */
  startDeltaMin: number;
  endDeltaMin: number;
  /** The target repeats: nothing may be written until a scope is answered. */
  needsScope: boolean;
}

/**
 * The heads a line may open with. `reschedule` is `move` as a calendar spells
 * it, `delay` is `push`, and `pull` is the same grammar with the sign flipped —
 * "pull it in" is how an hour is asked for earlier.
 */
const MOVE_HEADS: Record<string, true> = { move: true, reschedule: true };
const SHIFT_HEADS: Record<string, 1 | -1> = { push: 1, delay: 1, pull: -1 };

/**
 * Whether a line opens with one of them, so a caller can skip assembling a
 * corpus for a line that cannot be an edit. The same table `parseQuickEdit`
 * reads: a second list of verbs somewhere else is a second grammar.
 */
export function hasEditVerb(input: string): boolean {
  const head = input.trim().split(/\s+/, 1)[0]?.toLowerCase() ?? "";
  return MOVE_HEADS[head] !== undefined || SHIFT_HEADS[head] !== undefined;
}

/**
 * `to` and `by` are connectors here and nowhere else. The verb head is what
 * makes them structural — `move standup to 10`, `push lunch by 30m` — where in
 * a bare quick-add line `to` belongs to titles far more often than to times.
 */
const EDIT_FILLER = new Set([...FILLER, "to", "by"]);

/**
 * The event a verb's name means: the best `fuzzyScore` against the titles the
 * caller had on screen, ties going to the one nearest the day being looked at,
 * which is the palette's own tiebreak.
 *
 * A subscription is not a candidate at all. It is read-only in every other
 * surface, and a verb whose only outcome is a toasted refusal is a verb that
 * should not be offered. Skipping a candidate is not refusing the line: the
 * ranking carries on over the rest, so the name falls to the next target that
 * answers it, and the caller gets `null` only when none does. The row prints
 * the event it resolved to, which is what keeps that fall-through readable.
 */
function bestTarget(
  name: string,
  targets: EditTarget[],
  reference: Date,
  usable: (target: EditTarget) => boolean,
): EditTarget | null {
  if (!name) return null;
  const near = reference.getTime();
  let best: EditTarget | null = null;
  let score = 0;
  for (const target of targets) {
    if (target.readOnly || !usable(target)) continue;
    const hit = fuzzyScore(target.title, name);
    if (hit === null) continue;
    if (
      best === null ||
      hit > score ||
      (hit === score && Math.abs(target.start - near) < Math.abs(best.start - near))
    ) {
      best = target;
      score = hit;
    }
  }
  return best;
}

/** One resolved edit, with the shift the shell commits it by. */
function editing(verb: EditVerb, target: EditTarget, start: number, end: number): QuickEdit | null {
  // A line that names where an event already is names no edit.
  if (start === target.start && end === target.end) return null;
  return {
    verb,
    target,
    start,
    end,
    startDeltaMin: (start - target.start) / 60_000,
    endDeltaMin: (end - target.end) / 60_000,
    needsScope: target.repeating,
  };
}

/**
 * `move standup to 10`, `push lunch 30m` → one edit to one event, or `null`.
 *
 * The verb is a head on the line and the rest is the grammar quick-add already
 * reads: a time, a date or a length, peeled off the end right to left, with
 * whatever is left naming the target. That name is ranked with `fuzzyScore`
 * against the titles the caller passed, so `move sup to 10` finds the standup.
 *
 * Three rules earn their keep:
 *
 * - **A verb head is not a reserved word.** `move sofa 3pm` with no event
 *   called sofa is still an event called "move sofa", so this returns `null`
 *   and quick-add keeps the line. The two only ever disagree when a real event
 *   answers the verb.
 * - **A clock needs something with a clock.** An all-day event has none, so it
 *   is no candidate for `push`, `pull`, or a `move` that names an hour; a
 *   `move` naming only a day still moves one. A skipped candidate leaves the
 *   name to the next target that answers it, here as for a subscription.
 * - **Duration is preserved.** A verb moves an event, it does not resize one —
 *   unless the line names both ends itself (`move sync to 13:00-14:00`), which
 *   is the one spelling that says otherwise.
 */
export function parseQuickEdit(
  input: string,
  targets: EditTarget[],
  reference: Date,
): QuickEdit | null {
  // The same joining quick-add does, so `move sync to 13:00 - 14:00` is one
  // token where `one-on-one` is left alone.
  const tokens = input
    .trim()
    .replace(/(\d)\s*[-–—]\s*(\d)/g, "$1-$2")
    .split(/\s+/)
    .filter(Boolean);
  const head = tokens[0]?.toLowerCase();
  // A verb, a name and a when: nothing shorter can be an edit.
  if (!head || tokens.length < 3) return null;
  if (!hasEditVerb(head)) return null;

  const words = tokens.slice(1);
  let end = words.length;
  const phrase = (from: number, to: number) => words.slice(from, to).join(" ");

  /** Quick-add's own right-to-left claim, over this line's filler. */
  function claim<T>(count: number, read: (value: string) => T | null): T | null {
    for (let n = Math.min(count, end); n >= 1; n--) {
      const value = read(phrase(end - n, end));
      if (value !== null) {
        end -= n;
        while (end > 0 && EDIT_FILLER.has(words[end - 1].toLowerCase())) end -= 1;
        return value;
      }
    }
    return null;
  }

  const direction = SHIFT_HEADS[head];
  if (direction !== undefined) {
    const minutes = claim(2, (value) => {
      const length = parseDurationToken(value);
      return length !== null && length > 0 ? length : null;
    });
    if (minutes === null) return null;
    const target = bestTarget(phrase(0, end).trim(), targets, reference, (t) => !t.allDay);
    if (!target) return null;
    // Milliseconds, deliberately: half an hour later is half an hour of real
    // time, whatever the day does about summer time in between.
    const shift = direction * minutes * 60_000;
    return editing(
      direction > 0 ? "push" : "pull",
      target,
      target.start + shift,
      target.end + shift,
    );
  }

  let span: Span | null = null;
  let on: Date | null = null;
  while (end > 0) {
    // Time before date, as in quick-add: a bare number beside a name is an
    // hour, so `move standup to 10` is ten o'clock and not the tenth.
    if (span === null) {
      const value = claim(2, parseSpan);
      if (value !== null) {
        span = value;
        continue;
      }
    }
    if (on === null) {
      const value = claim(DATE_WORDS, (value) => parseDate(value, reference));
      if (value !== null) {
        on = startOfDay(value);
        continue;
      }
    }
    break;
  }
  if (span === null && on === null) return null;

  const target = bestTarget(
    phrase(0, end).trim(),
    targets,
    reference,
    (t) => !t.allDay || span === null,
  );
  if (!target) return null;

  const from = new Date(target.start);
  const until = new Date(target.end);
  const day = on ?? startOfDay(from);
  const startMin = span ? span.startMin : minutesOfDay(from);
  const nextStart = atMinutes(day, startMin);
  // The end keeps its own place in the span: the same day shift and the same
  // clock shift, both built as local times, so a day-long event still ends on
  // midnight after a move across a summer-time boundary.
  const nextEnd =
    span?.endMin != null
      ? atMinutes(day, span.endMin)
      : atMinutes(
          addDays(startOfDay(until), daysBetween(startOfDay(from), day)),
          minutesOfDay(until) + startMin - minutesOfDay(from),
        );
  return editing("move", target, nextStart.getTime(), nextEnd.getTime());
}
