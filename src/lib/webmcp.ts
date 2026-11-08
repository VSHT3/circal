/* ------------------------------------------------------------------ *
 * WebMCP: the calendar's tools, registered with the browser's own agent.
 *
 * `document.modelContext.registerTool` lets an agent running in this
 * browser (the built-in one, an extension, DevTools) call into the page
 * instead of guessing at its DOM. The agent, the tools and the calendar
 * are all in one tab, so no key moves and nothing new leaves the device.
 *
 * Built on the same domain functions the dial and the MCP server read
 * (`dayAgenda`, `freeGaps`, `scoreEventBy`, `parseQuickAdd`), never a
 * second copy of them. Answers are plain objects, which is what the API
 * hands an agent. Writes go through the shell, so an agent's quick-add
 * toasts, lands on its day and is one ⌘Z away, exactly as a typed one is.
 * A refusal is returned as `{ error }` rather than thrown: the browser
 * forwards a thrown error to the agent as a bare failure, losing the
 * reason it could have corrected itself with.
 * ------------------------------------------------------------------ */

import {
  dayAgenda,
  freeGaps,
  scoreEventBy,
  type CalEvent,
  type Calendar,
  type Occurrence,
} from "./events";
import { parseQuickAdd, type QuickAdd, type QuickTask } from "./quickadd";
import { compareTasks, scoreTaskBy, taskState, type Task } from "./tasks";
import { atMinutes, dayKey, fromDayKey, parseClock } from "./time";

/** What the tools read and do, supplied by the shell. */
export interface WebMcpHost {
  /** Everything the dial shows: the user's events and every subscription's. */
  read(): {
    events: CalEvent[];
    calendars: Calendar[];
    tasks: Task[];
    wakingFrom: number;
    wakingTo: number;
    defaultDuration: number;
  };
  quickAdd(spec: QuickAdd | QuickTask): void;
  /** Ticks a task off or back on, through the shell's own tick. */
  toggleTask(id: string): void;
  /** Shows a day on the dial. */
  openDay(day: Date): void;
  now(): Date;
}

type Schema = Record<string, unknown>;

export interface WebMcpTool {
  name: string;
  description: string;
  inputSchema: Schema;
  annotations: { readOnlyHint: boolean; untrustedContentHint: boolean };
  execute(input: Record<string, unknown>): unknown;
}

/** The slice of `document.modelContext` this file uses. */
export interface ModelContextLike {
  registerTool(tool: WebMcpTool, options: { signal: AbortSignal }): unknown;
}

/** Search results returned at most, the MCP server's own cap. */
const SEARCH_LIMIT = 20;

const DATE = {
  type: "string",
  pattern: "^\\d{4}-\\d{2}-\\d{2}$",
  description: "A local day, YYYY-MM-DD.",
};

/** A day key that names a real day, or `null`. `2026-02-30` is not one. */
function readDay(value: unknown): Date | null {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const day = fromDayKey(value);
  return dayKey(day) === value ? day : null;
}

/** Local wall time without a zone, the way a person reads the dial. */
function localStamp(at: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${dayKey(at)}T${pad(at.getHours())}:${pad(at.getMinutes())}`;
}

const minutesStamp = (day: Date, minutes: number) => localStamp(atMinutes(day, minutes));

function calendarName(calendars: Calendar[], id: string): string {
  return calendars.find((c) => c.id === id)?.name ?? "";
}

function occurrenceOf(occ: Occurrence, calendars: Calendar[]) {
  const pip = Boolean(occ.task) && occ.start.getTime() === occ.end.getTime();
  return {
    id: occ.event.id,
    title: occ.event.title || "Untitled",
    calendar: calendarName(calendars, occ.event.calendarId),
    kind: occ.task ? (pip ? "task due" : "task plan") : "event",
    allDay: occ.event.allDay,
    start: localStamp(occ.start),
    ...(pip ? {} : { end: localStamp(occ.end) }),
    ...(occ.task ? { done: occ.done } : {}),
    readOnly: Boolean(calendars.find((c) => c.id === occ.event.calendarId)?.feed),
  };
}

function taskOf(task: Task, calendars: Calendar[], now: Date) {
  return {
    id: task.id,
    title: task.title || "Untitled",
    calendar: calendarName(calendars, task.calendarId),
    due: task.dueAllDay ? dayKey(new Date(task.due)) : localStamp(new Date(task.due)),
    state: taskState(task, now),
    estimateMinutes: task.estimate,
    priority: (["normal", "high", "urgent"] as const)[task.priority],
  };
}

const NOT_A_DAY = { error: "Pass the day as YYYY-MM-DD." };

/** Every tool, bound to one host. Pure apart from what the host does. */
export function webMcpTools(host: WebMcpHost): WebMcpTool[] {
  return [
    {
      name: "list_day",
      description:
        "Lists everything on one local day: events, task plans and timed task deadlines, " +
        "recurrence expanded, in start order.",
      inputSchema: { type: "object", properties: { date: DATE }, required: ["date"] },
      annotations: { readOnlyHint: true, untrustedContentHint: true },
      execute({ date }) {
        const day = readDay(date);
        if (!day) return NOT_A_DAY;
        const { events, calendars, tasks } = host.read();
        const agenda = dayAgenda(events, calendars, day, tasks);
        return { date, occurrences: agenda.all.map((occ) => occurrenceOf(occ, calendars)) };
      },
    },
    {
      name: "free_slots",
      description:
        "Finds gaps on one day long enough for something, inside the user's waking hours " +
        "unless a window is given.",
      inputSchema: {
        type: "object",
        properties: {
          date: DATE,
          minutes: { type: "integer", minimum: 1, description: "The shortest gap wanted." },
          from: { type: "string", description: "Window start, HH:MM." },
          to: { type: "string", description: "Window end, HH:MM." },
        },
        required: ["date", "minutes"],
      },
      annotations: { readOnlyHint: true, untrustedContentHint: false },
      execute({ date, minutes, from, to }) {
        const day = readDay(date);
        if (!day) return NOT_A_DAY;
        if (typeof minutes !== "number" || !Number.isInteger(minutes) || minutes < 1) {
          return { error: "Pass minutes as a whole number above zero." };
        }
        const data = host.read();
        const fromMin = from === undefined ? data.wakingFrom : clockOf(from);
        const toMin = to === undefined ? data.wakingTo : clockOf(to);
        if (fromMin === null || toMin === null || toMin <= fromMin) {
          return { error: "Pass from and to as HH:MM, with to after from." };
        }
        const occs = dayAgenda(data.events, data.calendars, day, data.tasks).all;
        return {
          date,
          gaps: freeGaps(occs, minutes, fromMin, toMin).map((gap) => ({
            start: minutesStamp(day, gap.start),
            end: minutesStamp(day, gap.end),
            minutes: gap.end - gap.start,
          })),
        };
      },
    },
    {
      name: "search",
      description: "Ranked search over event and task titles, locations and notes.",
      inputSchema: {
        type: "object",
        properties: { query: { type: "string", description: "Words to look for." } },
        required: ["query"],
      },
      annotations: { readOnlyHint: true, untrustedContentHint: true },
      execute({ query }) {
        if (typeof query !== "string" || !query.trim()) return { error: "Pass a query." };
        const { events, calendars, tasks } = host.read();
        const hits = [
          ...events.map((event) => ({
            hit: scoreEventBy(event, query),
            row: {
              id: event.id,
              title: event.title || "Untitled",
              calendar: calendarName(calendars, event.calendarId),
              kind: "event",
              start: event.allDay
                ? dayKey(new Date(event.start))
                : localStamp(new Date(event.start)),
            },
          })),
          ...tasks.map((task) => ({
            hit: scoreTaskBy(task, query),
            row: { ...taskOf(task, calendars, host.now()), kind: "task" },
          })),
        ]
          .filter((entry) => entry.hit !== null)
          .sort((a, b) => b.hit!.score - a.hit!.score)
          .slice(0, SEARCH_LIMIT);
        return {
          query,
          results: hits.map(({ hit, row }) => ({ ...row, matched: hit!.field })),
        };
      },
    },
    {
      name: "list_tasks",
      description: "Lists every task, soonest deadline first, with its state and estimate.",
      inputSchema: { type: "object", properties: {} },
      annotations: { readOnlyHint: true, untrustedContentHint: true },
      execute() {
        const { calendars, tasks } = host.read();
        const now = host.now();
        return { tasks: [...tasks].sort(compareTasks).map((task) => taskOf(task, calendars, now)) };
      },
    },
    {
      name: "quick_add",
      description:
        "Creates an event or a task from one line, through the app's own quick-add grammar: " +
        '"lunch tomorrow 1pm 45m", "gym every monday 7am", "report due fri 5pm 2h !". ' +
        "The user sees it land and can undo it.",
      inputSchema: {
        type: "object",
        properties: {
          text: { type: "string", description: "The line, as a person would type it." },
          date: {
            ...DATE,
            description: "What relative words are measured from. Defaults to today.",
          },
        },
        required: ["text"],
      },
      annotations: { readOnlyHint: false, untrustedContentHint: false },
      execute({ text, date }) {
        if (typeof text !== "string" || !text.trim()) return { error: "Pass the line as text." };
        const reference = date === undefined ? host.now() : readDay(date);
        if (!reference) return NOT_A_DAY;
        const parsed = parseQuickAdd(text, reference, host.now(), host.read().defaultDuration);
        if (!parsed) {
          return {
            error:
              "That line names nothing beyond a title. Add a day, a time, a length or a " +
              'deadline, like "lunch tomorrow 1pm 45m" or "report due fri".',
          };
        }
        host.quickAdd(parsed);
        return parsed.kind === "task"
          ? {
              created: "task",
              title: parsed.title,
              due:
                parsed.dueMin === null
                  ? dayKey(parsed.day)
                  : minutesStamp(parsed.day, parsed.dueMin),
            }
          : {
              created: "event",
              title: parsed.title,
              start: parsed.allDay ? dayKey(parsed.day) : minutesStamp(parsed.day, parsed.startMin),
              ...(parsed.allDay ? {} : { end: minutesStamp(parsed.day, parsed.endMin) }),
            };
      },
    },
    {
      name: "toggle_done",
      description: "Ticks a task off, or back on if it was done.",
      inputSchema: {
        type: "object",
        properties: { id: { type: "string", description: "The task's id." } },
        required: ["id"],
      },
      annotations: { readOnlyHint: false, untrustedContentHint: false },
      execute({ id }) {
        const { events, tasks } = host.read();
        const task = tasks.find((t) => t.id === id);
        if (!task) {
          return events.some((e) => e.id === id)
            ? { error: "That id is an event; only a task can be ticked." }
            : { error: "No task has that id." };
        }
        host.toggleTask(task.id);
        return { id: task.id, done: !task.done };
      },
    },
    {
      name: "open_day",
      description: "Shows one day on the dial, so the user can see what is being discussed.",
      inputSchema: { type: "object", properties: { date: DATE }, required: ["date"] },
      annotations: { readOnlyHint: false, untrustedContentHint: false },
      execute({ date }) {
        const day = readDay(date);
        if (!day) return NOT_A_DAY;
        host.openDay(day);
        return { opened: date };
      },
    },
  ];
}

function clockOf(value: unknown): number | null {
  return typeof value === "string" ? parseClock(value) : null;
}

/** Registers every tool until `signal` aborts. */
export async function registerWebMcp(
  context: ModelContextLike,
  host: WebMcpHost,
  signal: AbortSignal,
): Promise<void> {
  await Promise.all(webMcpTools(host).map((tool) => context.registerTool(tool, { signal })));
}
