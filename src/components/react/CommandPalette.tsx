/* ------------------------------------------------------------------ *
 * ⌘P palette — jump to a date, find an event, run a command. Every
 * result is flattened into one keyboard-navigable list regardless of
 * which group it renders under.
 * ------------------------------------------------------------------ */

import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import {
  ArrowLeft,
  ArrowRight,
  CalendarClock,
  CalendarDays,
  CalendarSearch,
  ClipboardCopy,
  Circle,
  CircleDot,
  Clock3,
  Download,
  Grid2x2,
  Grid3x3,
  Hourglass,
  Link,
  Maximize,
  PanelLeft,
  Plus,
  Redo2,
  RefreshCw,
  Search,
  SettingsIcon,
  Target,
  Undo2,
  Upload,
} from "lucide-react";
import { useFocusTrap } from "@/components/react/hooks";
import { Kbd, MOD } from "@/components/react/ui/primitives";
import { CalendarMark } from "@/components/react/ui/icons";
import type { CommandPaletteProps } from "@/components/react/types";
import { colorOf, freeGaps, markOf, repeats, scoreEvent, type CalEvent } from "@/lib/events";
import { scoreTask, type Task } from "@/lib/tasks";
import { fuzzyScore } from "@/lib/fuzzy";
import {
  hasEditVerb,
  parseDate,
  parseQuickAdd,
  parseQuickEdit,
  parseSlot,
  repeatPhrase,
  type EditTarget,
  type EditVerb,
} from "@/lib/quickadd";
import { dayCopies } from "@/lib/store";
import {
  MINUTES_PER_DAY,
  addDays,
  atMinutes,
  formatDuration,
  formatRelativeDay,
  formatTimeShort,
  isSameDay,
  minutesOfDay,
  MONTHS,
  snap,
  WEEKDAYS,
} from "@/lib/time";
import { cn } from "@/lib/utils";

const EASE = [0.32, 0.72, 0, 1] as const;

/* `fuzzyScore` is still the row matcher below — an event's own score lives in
   `scoreEvent`, shared with the life grid's search. */

/** One row in the flattened, keyboard-navigable result list. */
interface Row {
  id: string;
  icon?: ReactNode;
  /** A calendar's own glyph, in whatever colour the row resolved: the shape
   *  says which calendar, the colour still says which event. Takes the slot
   *  `icon` would have used, because a row has one thing on its left. */
  mark?: { icon: string; color: string };
  title: string;
  meta?: ReactNode;
  run: () => void;
  /**
   * The row's second verb, on ⌘↵ and on the foot of the panel.
   *
   * A row can only name one target, so a per-event action has to hang off the
   * event's own row — a `Duplicate …` row of its own would either double the
   * result list or guess which match it meant. ⌘ is the modifier because it is
   * already what a drag on the arc uses for this.
   */
  alt?: { label: string; run: () => void };
}

interface Group {
  title: string;
  rows: Row[];
}

const CHROME_ICON_PROPS = { size: 15, strokeWidth: 1.75 as const, className: "text-ink-3" };

/** What each verb is called on its row. `delay` and `reschedule` are spellings
 *  of `push` and `move`, so the row prints the one word either reads as. */
const VERB_LABELS: Record<EditVerb, string> = { move: "Move", push: "Push", pull: "Pull" };

export default function CommandPalette({
  open,
  onClose,
  day,
  now,
  view,
  sidebarOpen,
  ambient,
  events,
  calendars,
  occurrences,
  tasks,
  actions,
  settings,
  onSearch,
}: CommandPaletteProps) {
  const { clock, inheritMarks, defaultDuration, wakingFrom, wakingTo } = settings;

  const reducedMotion = useReducedMotion();
  const [query, setQuery] = useState("");
  const [highlighted, setHighlighted] = useState(0);
  const itemRefs = useRef<Array<HTMLDivElement | null>>([]);
  const dialog = useFocusTrap<HTMLDivElement>(open);

  // Reset during render on the open transition rather than in an effect: an
  // effect would paint last session's query for one frame before clearing it.
  const [wasOpen, setWasOpen] = useState(open);
  if (wasOpen !== open) {
    setWasOpen(open);
    if (open) {
      setQuery("");
      setHighlighted(0);
    }
  }

  const q = query.trim().toLowerCase();
  /** Typing at the life grid: the query is lighting the field behind us. */
  const threading = view === "life" && q !== "";

  const jumpDate = useMemo(() => parseDate(query, day), [query, day]);
  const jumpRows: Row[] = useMemo(() => {
    if (!jumpDate) return [];
    // The year, printed exactly when it is not this one: a row that points a
    // year out and does not say so reads as pointing nearby — measured on a
    // user, twice, back when a past month-day rolled forward.
    const year = jumpDate.getFullYear() !== now.getFullYear() ? `, ${jumpDate.getFullYear()}` : "";
    const label = `Jump to ${WEEKDAYS[jumpDate.getDay()]}, ${MONTHS[jumpDate.getMonth()]} ${jumpDate.getDate()}${year}`;
    /**
     * The jump row's second verb: copy that day's events onto the selected
     * one — "same as last Tuesday", with the day the query just named as the
     * source. Counted off `dayCopies` itself, so the label promises exactly
     * what the commit lands (the create row's rule: printed before Enter),
     * and absent when there is nothing to copy — a verb that would toast a
     * refusal is a verb that should not be offered. Subscriptions filtered
     * out first: a feed's occurrence copied into a calendar the sender does
     * not own is the surprise the Duplicate verb already refuses.
     */
    const feedIds = new Set(calendars.filter((c) => c.feed).map((c) => c.id));
    const copies = isSameDay(jumpDate, day)
      ? 0
      : dayCopies(
          events.filter((e) => !feedIds.has(e.calendarId)),
          calendars,
          jumpDate,
          day,
        ).length;
    return [
      {
        id: "jump",
        icon: <CalendarSearch {...CHROME_ICON_PROPS} />,
        title: label,
        run: () => {
          // `goDay` already lands on the day view.
          actions.goDay(jumpDate);
          onClose();
        },
        alt:
          copies > 0
            ? {
                label: `Copy ${copies} event${copies === 1 ? "" : "s"} here`,
                run: () => {
                  actions.duplicateDay(jumpDate);
                  onClose();
                },
              }
            : undefined,
      },
    ];
  }, [jumpDate, day, now, events, calendars, actions, onClose]);

  /**
   * Quick-add: the whole line as one event or task, above everything else. It
   * is safe at the top because `parseQuickAdd` returns nothing unless the line
   * names more than a title — a plain search never grows a create row, and a
   * bare date is a jump rather than an all-day event with no name.
   */
  const createRows: Row[] = useMemo(() => {
    const parsed = parseQuickAdd(query, day, now, defaultDuration);
    if (!parsed) return [];
    const run = () => {
      actions.quickAdd(parsed);
      onClose();
    };
    if (parsed.kind === "task") {
      const { title, day: on, dueMin, estimate, priority } = parsed;
      // The Tasks section's own `DUE …` voice, then the guess and the rank,
      // each only when the line said it, so the row reads back what was typed.
      const due = `DUE ${formatRelativeDay(on, now)}${dueMin === null ? "" : ` ${formatTimeShort(atMinutes(on, dueMin), clock)}`}`;
      const guess = estimate === null ? "" : ` · ${formatDuration(estimate)}`;
      const rank = priority === 2 ? " · URGENT" : priority === 1 ? " · HIGH" : "";
      return [
        {
          id: "create",
          icon: <CircleDot {...CHROME_ICON_PROPS} />,
          title: `Create task “${title}”`,
          meta: <span className="label text-ink-3">{`${due}${guess}${rank}`}</span>,
          run,
        },
      ];
    }
    const { title, day: on, startMin, endMin, allDay, repeat } = parsed;
    // Printed before it is committed: this row creates without a review step,
    // so what it resolved to — the day, the span, the rule — has to be visible
    // in the row itself.
    const when = allDay
      ? "ALL DAY"
      : `${formatTimeShort(atMinutes(on, startMin), clock)} – ${formatTimeShort(atMinutes(on, endMin), clock)}`;
    const rule = repeat ? ` · ${repeatPhrase(repeat)}` : "";
    return [
      {
        id: "create",
        icon: <Plus {...CHROME_ICON_PROPS} />,
        title: `Create “${title}”`,
        meta: (
          <span className="label text-ink-3">{`${formatRelativeDay(on, now)} · ${when}${rule}`}</span>
        ),
        run,
      },
    ];
  }, [query, day, now, clock, defaultDuration, actions, onClose]);

  /**
   * A verb line: `move standup to 10`, `push lunch 30m`. One event, one edit,
   * and the same bar the create row above it meets — the row prints where the
   * edit lands before Enter, because there is no review step after it.
   *
   * The corpus is the one the Events section ranks, so what a verb can reach
   * is exactly what the palette can find. A subscription is not in it:
   * `parseQuickEdit` drops read-only targets rather than offering a verb whose
   * only outcome would be a refusal.
   */
  const editRows: Row[] = useMemo(() => {
    // Asked before the corpus is built: most keystrokes are not a verb line,
    // and a copy of every event per keystroke to find that out is one nobody
    // reads.
    if (!hasEditVerb(query)) return [];
    const feeds = new Set(calendars.filter((c) => c.feed).map((c) => c.id));
    const targets: EditTarget[] = events.map((event) => ({
      id: event.id,
      title: event.title,
      start: event.start,
      end: event.end,
      allDay: event.allDay,
      repeating: repeats(event),
      readOnly: feeds.has(event.calendarId),
    }));
    const edit = parseQuickEdit(query, targets, day);
    if (!edit) return [];
    const start = new Date(edit.start);
    const when = edit.target.allDay
      ? "ALL DAY"
      : `${formatTimeShort(start, clock)} – ${formatTimeShort(new Date(edit.end), clock)}`;
    // The row says the question is coming: Enter on a repeating event opens the
    // scope card rather than writing, and a keystroke whose outcome is a modal
    // should say so before it is pressed.
    const asks = edit.needsScope ? " · Repeats" : "";
    return [
      {
        id: "edit",
        icon: <CalendarClock {...CHROME_ICON_PROPS} />,
        title: `${VERB_LABELS[edit.verb]} “${edit.target.title || "Untitled"}”`,
        meta: (
          <span className="label text-ink-3">{`${formatRelativeDay(start, now)} · ${when}${asks}`}</span>
        ),
        run: () => {
          actions.quickEdit(edit);
          onClose();
        },
      },
    ];
  }, [query, events, calendars, day, now, clock, actions, onClose]);

  /**
   * Free slots on the selected day. The dial already makes gaps the most
   * legible thing on the face; this only makes them addressable — and each
   * row opens a draft already filling the slot it names.
   */
  const freeRows: Row[] = useMemo(() => {
    const wanted = parseSlot(query);
    if (wanted === null || wanted <= 0) return [];

    // A slot that started twenty minutes ago is not free, it is late.
    const earliest = isSameDay(day, now) ? snap(minutesOfDay(now) + 7.5, 15) : 0;
    const waking = { from: Math.max(wakingFrom, earliest), to: wakingTo };
    const whole = { from: earliest, to: MINUTES_PER_DAY };

    // Waking hours first; only offer 6 AM or 11 PM when the day has nothing else.
    let gaps = freeGaps(occurrences, wanted, waking.from, waking.to);
    if (gaps.length === 0) gaps = freeGaps(occurrences, wanted, whole.from, whole.to);

    return gaps.slice(0, 5).map((gap) => ({
      id: `free-${gap.start}`,
      icon: <Hourglass {...CHROME_ICON_PROPS} />,
      title: `${formatTimeShort(atMinutes(day, gap.start), clock)} – ${formatTimeShort(atMinutes(day, gap.end), clock)}`,
      meta: <span className="label text-ink-3">{formatDuration(gap.end - gap.start)} free</span>,
      run: () => {
        actions.newEventAt(gap.start, Math.min(gap.start + wanted, gap.end));
        onClose();
      },
    }));
  }, [query, occurrences, day, now, clock, actions, onClose, wakingFrom, wakingTo]);

  /**
   * Every event, ranked rather than filtered. `scoreEvent` answers "how well
   * does this event match", so the sort is score first and nearness to the day
   * on screen second — which is exactly the old order when the query is empty,
   * because an empty query scores every candidate the same.
   *
   * `best` — the top row's own score — rides along so the section can be
   * placed against Commands' best answer below, in one scale: `scoreEvent`'s
   * title score *is* `fuzzyScore`, unpenalised.
   */
  const eventHits: { rows: Row[]; best: number } = useMemo(() => {
    const feeds = new Set(calendars.filter((c) => c.feed).map((c) => c.id));
    const scored = events
      .map((event) => ({ event, score: scoreEvent(event, q) }))
      .filter((row): row is { event: CalEvent; score: number } => row.score !== null)
      .sort(
        (a, b) =>
          b.score - a.score ||
          Math.abs(a.event.start - day.getTime()) - Math.abs(b.event.start - day.getTime()),
      )
      .slice(0, 8);
    const best = scored[0]?.score ?? 0;
    const rows = scored.map(({ event }) => ({
      id: `event-${event.id}`,
      mark: { icon: markOf(event, calendars, inheritMarks), color: colorOf(event, calendars) },
      title: event.title,
      meta: (
        <span className="label text-ink-3">
          {event.allDay
            ? "ALL DAY"
            : `${formatRelativeDay(new Date(event.start))} ${formatTimeShort(new Date(event.start), clock)}`}
        </span>
      ),
      run: () => {
        actions.goDay(new Date(event.start));
        actions.openEvent(event);
        onClose();
      },
      // A subscription is read-only in every other surface and this is not
      // the exception: the copy would have to land in a calendar the sender
      // does not own, which is a decision with a surprise in it.
      alt: feeds.has(event.calendarId)
        ? undefined
        : {
            label: "Duplicate",
            run: () => {
              // The copy opens on the original's own day. An editor over a
              // face that cannot show what is being edited is a form.
              actions.goDay(new Date(event.start));
              actions.duplicateEvent(event);
              onClose();
            },
          },
    }));
    return { rows, best };
  }, [events, q, day, calendars, clock, actions, onClose, inheritMarks]);

  /**
   * Every task, through `scoreTask` — the same engine and the same penalty
   * structure the event rows take, so the list and the lit faces cannot
   * disagree about a hit. Primary opens the task card on the due day; the
   * alt is Schedule, the drag's keyboard equivalent, withheld from a done
   * task — planning finished work is a verb with no meaning.
   */
  const taskHits: { rows: Row[]; best: number } = useMemo(() => {
    const scored = tasks
      .map((task) => ({ task, score: scoreTask(task, q) }))
      .filter((row): row is { task: Task; score: number } => row.score !== null)
      .sort(
        (a, b) =>
          b.score - a.score ||
          Math.abs(a.task.due - day.getTime()) - Math.abs(b.task.due - day.getTime()),
      )
      .slice(0, 8);
    const best = scored[0]?.score ?? 0;
    const rows = scored.map(({ task }) => ({
      id: `task-${task.id}`,
      mark: { icon: markOf(task, calendars, inheritMarks), color: colorOf(task, calendars) },
      title: task.title,
      meta: (
        <span className="label text-ink-3">
          {task.done
            ? "DONE"
            : task.dueAllDay
              ? `DUE ${formatRelativeDay(new Date(task.due))}`
              : `DUE ${formatRelativeDay(new Date(task.due))} ${formatTimeShort(new Date(task.due), clock)}`}
        </span>
      ),
      run: () => {
        actions.goDay(new Date(task.due));
        actions.editTask(task.id);
        onClose();
      },
      alt: task.done
        ? undefined
        : {
            label: "Schedule",
            run: () => {
              actions.scheduleTask(task.id);
              onClose();
            },
          },
    }));
    return { rows, best };
  }, [tasks, q, day, calendars, clock, actions, onClose, inheritMarks]);

  const commandHits: { rows: Row[]; best: number } = useMemo(() => {
    const base: Row[] = [
      {
        id: "cmd-new-event",
        icon: <Plus {...CHROME_ICON_PROPS} />,
        title: "New event",
        meta: (
          <>
            <Kbd>{MOD}</Kbd>
            <Kbd>N</Kbd>
          </>
        ),
        run: () => {
          actions.newEvent();
          onClose();
        },
      },
      {
        id: "cmd-new-task",
        icon: <CircleDot {...CHROME_ICON_PROPS} />,
        title: "New task",
        meta: (
          <>
            <Kbd>{MOD}</Kbd>
            <Kbd>⇧</Kbd>
            <Kbd>N</Kbd>
          </>
        ),
        run: () => {
          actions.newTask();
          onClose();
        },
      },
      {
        id: "cmd-go-today",
        icon: <CalendarDays {...CHROME_ICON_PROPS} />,
        title: "Go to today",
        meta: <Kbd>T</Kbd>,
        run: () => {
          actions.goToday();
          onClose();
        },
      },
      {
        id: "cmd-day-view",
        icon: <Circle {...CHROME_ICON_PROPS} />,
        title: "Day view",
        meta: (
          <>
            <Kbd>{MOD}</Kbd>
            <Kbd>D</Kbd>
          </>
        ),
        run: () => {
          actions.setView("day");
          onClose();
        },
      },
      {
        id: "cmd-week-view",
        icon: <Target {...CHROME_ICON_PROPS} />,
        title: "Week view",
        // ⌘E and not ⌘W, which no browser hands over: the same spelling the
        // top bar's Week segment names in its tooltip.
        meta: (
          <>
            <Kbd>{MOD}</Kbd>
            <Kbd>E</Kbd>
          </>
        ),
        run: () => {
          actions.setView("week");
          onClose();
        },
      },
      {
        id: "cmd-year-view",
        icon: <Grid2x2 {...CHROME_ICON_PROPS} />,
        title: "Year view",
        meta: (
          <>
            <Kbd>{MOD}</Kbd>
            <Kbd>Y</Kbd>
          </>
        ),
        run: () => {
          actions.setView("year");
          onClose();
        },
      },
      {
        id: "cmd-life-view",
        icon: <Grid3x3 {...CHROME_ICON_PROPS} />,
        title: "Life view",
        meta: (
          <>
            <Kbd>{MOD}</Kbd>
            <Kbd>L</Kbd>
          </>
        ),
        run: () => {
          actions.setView("life");
          onClose();
        },
      },
      {
        id: "cmd-tomorrow",
        icon: <ArrowRight {...CHROME_ICON_PROPS} />,
        title: "Tomorrow",
        // The shell's arrows step whatever the view counts in — a day here, a
        // week or a year elsewhere — so the chip is true on the dial, which is
        // the view this row's own day-step answers for.
        meta: <Kbd>→</Kbd>,
        run: () => {
          actions.goDay(addDays(day, 1));
          onClose();
        },
      },
      {
        id: "cmd-yesterday",
        icon: <ArrowLeft {...CHROME_ICON_PROPS} />,
        title: "Yesterday",
        meta: <Kbd>←</Kbd>,
        run: () => {
          actions.goDay(addDays(day, -1));
          onClose();
        },
      },
      {
        id: "cmd-toggle-sidebar",
        icon: <PanelLeft {...CHROME_ICON_PROPS} />,
        title: sidebarOpen ? "Hide sidebar" : "Show sidebar",
        meta: (
          <>
            <Kbd>{MOD}</Kbd>
            <Kbd>B</Kbd>
          </>
        ),
        run: () => {
          actions.toggleSidebar();
          onClose();
        },
      },
      {
        id: "cmd-ambient",
        icon: <Maximize {...CHROME_ICON_PROPS} />,
        title: ambient ? "Leave ambient mode" : "Ambient mode",
        meta: <Kbd>F</Kbd>,
        run: () => {
          actions.toggleAmbient();
          onClose();
        },
      },
      {
        id: "cmd-clock",
        icon: <Clock3 {...CHROME_ICON_PROPS} />,
        title: clock === "12h" ? "Use the 24-hour dial (00–23)" : "Use the 12-hour dial (AM/PM)",
        run: () => {
          actions.setClock(clock === "12h" ? "24h" : "12h");
          onClose();
        },
      },
      {
        id: "cmd-settings",
        icon: <SettingsIcon {...CHROME_ICON_PROPS} />,
        title: "Settings",
        meta: (
          <>
            <Kbd>{MOD}</Kbd>
            <Kbd>,</Kbd>
          </>
        ),
        run: () => {
          actions.openSettings();
          onClose();
        },
      },
      {
        id: "cmd-undo",
        icon: <Undo2 {...CHROME_ICON_PROPS} />,
        title: "Undo",
        meta: (
          <>
            <Kbd>{MOD}</Kbd>
            <Kbd>Z</Kbd>
          </>
        ),
        run: () => {
          actions.undo();
          onClose();
        },
      },
      {
        id: "cmd-redo",
        icon: <Redo2 {...CHROME_ICON_PROPS} />,
        title: "Redo",
        meta: (
          <>
            <Kbd>{MOD}</Kbd>
            <Kbd>⇧</Kbd>
            <Kbd>Z</Kbd>
          </>
        ),
        run: () => {
          actions.redo();
          onClose();
        },
      },
      {
        id: "cmd-export-ics",
        icon: <Download {...CHROME_ICON_PROPS} />,
        title: "Export events as .ics",
        run: () => {
          actions.exportIcs();
          onClose();
        },
      },
      // Beside the exports, because it is one: data leaving the app. The gaps
      // over the next seven days, as a link on the clipboard — the toast it
      // fires carries the same not-private disclosure the event share does.
      {
        id: "cmd-share-free",
        icon: <Link {...CHROME_ICON_PROPS} />,
        title: "Share free time as a link",
        run: () => {
          actions.shareFreeSlots();
          onClose();
        },
      },
      {
        id: "cmd-export-json",
        icon: <Download {...CHROME_ICON_PROPS} />,
        title: "Save a backup",
        run: () => {
          actions.exportBackup();
          onClose();
        },
      },
      // The palette closes first: the face is behind it, and what is copied
      // is what is drawn.
      {
        id: "cmd-copy-face",
        icon: <ClipboardCopy {...CHROME_ICON_PROPS} />,
        title: "Copy the face as an image",
        run: () => {
          onClose();
          actions.copyFace();
        },
      },
      {
        id: "cmd-import",
        icon: <Upload {...CHROME_ICON_PROPS} />,
        title: "Import a file…",
        run: () => {
          actions.importFile();
          onClose();
        },
      },
      // Only offered once there is something to refresh.
      ...(calendars.some((c) => c.feed)
        ? [
            {
              id: "cmd-refresh-feeds",
              icon: <RefreshCw {...CHROME_ICON_PROPS} />,
              title: "Refresh subscriptions",
              run: () => {
                actions.refreshFeeds();
                onClose();
              },
            },
          ]
        : []),
      ...calendars.map((cal) => ({
        id: `cmd-cal-${cal.id}`,
        mark: { icon: cal.icon, color: cal.color },
        title: cal.visible ? `Hide ${cal.name}` : `Show ${cal.name}`,
        run: () => {
          actions.toggleCalendar(cal.id);
          onClose();
        },
      })),
      // The only keyboard path to a calendar's name and colour: the sidebar's
      // pencil is a pointer affordance, and the sidebar is not on screen at
      // all on a phone.
      {
        id: "cmd-new-calendar",
        icon: <Plus {...CHROME_ICON_PROPS} />,
        title: "New calendar…",
        run: () => {
          actions.newCalendar();
          onClose();
        },
      },
      ...calendars.map((cal) => ({
        id: `cmd-cal-edit-${cal.id}`,
        mark: { icon: cal.icon, color: cal.color },
        title: `Edit ${cal.name}…`,
        run: () => {
          actions.editCalendar(cal.id);
          onClose();
        },
      })),
    ];
    // Ranked, not filtered, and only once there is a query: with the box empty
    // this list's own order is the answer — New event first, calendars last.
    if (!q) return { rows: base, best: 0 };
    const scored = base
      .map((row, index) => ({ row, index, score: fuzzyScore(row.title, q) }))
      .filter((hit): hit is { row: Row; index: number; score: number } => hit.score !== null)
      .sort((a, b) => b.score - a.score || a.index - b.index);
    return { rows: scored.map((hit) => hit.row), best: scored[0]?.score ?? 0 };
  }, [q, day, sidebarOpen, ambient, calendars, clock, actions, onClose]);

  const groups: Group[] = useMemo(() => {
    // The three ranked sections place themselves by their best answer, in the
    // one scale all their scores share (`fuzzyScore`; a title score is
    // exactly that). Typing a command's own name must not bury it under
    // fuzzy event matches — "new event" once sat below seven deadlines that
    // matched only through the forgiven typo, with Enter primed on the wrong
    // one. Ties keep the empty box's own order: Events, then Tasks, then
    // Commands — a stable sort over the list as written.
    const ranked = [
      { title: "Events", rows: eventHits.rows, best: eventHits.best },
      { title: "Tasks", rows: taskHits.rows, best: taskHits.best },
      { title: "Commands", rows: commandHits.rows, best: commandHits.best },
    ].sort((a, b) => b.best - a.best);
    return [
      { title: "Edit", rows: editRows },
      // One line names one thing. `move standup to 10` also parses as an event
      // called "move standup to", and offering both would put two rows with
      // one Enter between them under a sentence with a single meaning. The
      // verb yields the other way round for free: it resolves only when a real
      // event answers it, so `move sofa 3pm` is still a create row.
      { title: "Create", rows: editRows.length > 0 ? [] : createRows },
      { title: "Jump", rows: jumpRows },
      { title: "Free time", rows: freeRows },
      ...ranked,
    ].filter((g) => g.rows.length > 0);
  }, [editRows, createRows, jumpRows, freeRows, eventHits, taskHits, commandHits]);

  const flatItems = useMemo(() => groups.flatMap((g) => g.rows), [groups]);
  const indexById = useMemo(() => {
    const map = new Map<string, number>();
    flatItems.forEach((row, i) => map.set(row.id, i));
    return map;
  }, [flatItems]);

  /** The highlighted row's second verb, for ⌘↵ and for the foot of the panel.
   *  Most rows have none, which is why that line is half empty most of the
   *  time and fixed height always: a strip that appears would move the list. */
  const alt = flatItems[highlighted]?.alt;

  useEffect(() => {
    itemRefs.current[highlighted]?.scrollIntoView({ block: "nearest" });
  }, [highlighted]);

  function handleKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (flatItems.length > 0) setHighlighted((i) => (i + 1) % flatItems.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (flatItems.length > 0)
        setHighlighted((i) => (i - 1 + flatItems.length) % flatItems.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      // ⌘↵ takes the row's second verb, and falls through to nothing at all
      // when it has none — running the primary would make one modifier mean
      // "duplicate" on one row and "open" on the next.
      if (e.metaKey || e.ctrlKey) alt?.run();
      else flatItems[highlighted]?.run();
    } else if (e.key === "Escape") {
      e.preventDefault();
      // The shell listens for Escape on `window`, and by the time the event
      // gets there this close has already re-rendered it — so it would read
      // the palette as shut and take Escape's *next* meaning (leaving ambient)
      // in the same press. A key the panel handled stops at the panel.
      e.stopPropagation();
      onClose();
    } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "p") {
      // ⌘P is a toggle, and the shell's copy of it is off while a panel is up.
      e.preventDefault();
      e.stopPropagation();
      onClose();
    }
  }

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          className={cn(
            "fixed inset-0 z-[60] flex items-start justify-center pt-[18vh]",
            // Searching the life grid means the answer is *behind* this
            // overlay: a 2px blur is wider than a dot, so it would sand the
            // thread off the field the query just lit. Thinner scrim, no
            // blur, for exactly that case.
            threading ? "bg-black/35" : "bg-black/50 backdrop-blur-[2px]",
          )}
          onClick={onClose}
          role="presentation"
          initial={reducedMotion ? false : { opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={reducedMotion ? undefined : { opacity: 0 }}
          transition={{ duration: 0.16, ease: EASE }}
        >
          <motion.div
            ref={dialog}
            role="dialog"
            aria-modal="true"
            aria-label="Command palette"
            className="w-[520px] max-w-[90vw] overflow-hidden rounded-[14px] border border-hairline bg-surface shadow-[0_32px_80px_-20px_rgba(0,0,0,0.9)]"
            onClick={(e) => e.stopPropagation()}
            onKeyDown={handleKeyDown}
            initial={reducedMotion ? false : { opacity: 0, scale: 0.98 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={reducedMotion ? undefined : { opacity: 0, scale: 0.98 }}
            transition={{ duration: 0.16, ease: EASE }}
          >
            <div className="flex h-12 items-center gap-3 border-b border-hairline px-4">
              <Search size={15} className="shrink-0 text-ink-3" />
              <input
                autoFocus
                type="text"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setHighlighted(0);
                  if (view === "life" || view === "year") onSearch(e.target.value);
                }}
                placeholder="Search, jump to a date, find 45m free, run a command…"
                aria-label="Search, jump to a date, find free time, run a command"
                aria-controls="cmdk-listbox"
                aria-activedescendant={
                  flatItems[highlighted] ? `cmdk-option-${highlighted}` : undefined
                }
                role="combobox"
                aria-expanded
                aria-autocomplete="list"
                className="h-full flex-1 text-[15px] text-ink placeholder:text-ink-3"
              />
            </div>

            {flatItems.length === 0 ? (
              <div className="label py-8 text-center text-ink-4">No results</div>
            ) : (
              <div
                id="cmdk-listbox"
                role="listbox"
                className="no-scrollbar max-h-[46vh] overflow-y-auto py-1.5"
              >
                {groups.map((group) => (
                  <div key={group.title}>
                    <div className="label px-4 py-1.5 text-ink-4">{group.title}</div>
                    {group.rows.map((row) => {
                      const idx = indexById.get(row.id) ?? -1;
                      const active = idx === highlighted;
                      return (
                        // Keyboard control lives on the combobox input above
                        // (↑/↓/⏎); a focusable option would break that pattern.
                        // eslint-disable-next-line jsx-a11y/click-events-have-key-events -- ARIA combobox option
                        <div
                          key={row.id}
                          ref={(el) => {
                            itemRefs.current[idx] = el;
                          }}
                          id={`cmdk-option-${idx}`}
                          role="option"
                          aria-selected={active}
                          tabIndex={-1}
                          onMouseEnter={() => setHighlighted(idx)}
                          onClick={row.run}
                          className={cn(
                            "mx-1.5 flex h-9 cursor-pointer items-center gap-2.5 rounded-[8px] px-4 text-[13.5px] text-ink transition-colors",
                            active && "bg-(--veil-08)",
                          )}
                        >
                          {row.mark ? (
                            <span className="grid w-[15px] shrink-0 place-items-center">
                              <CalendarMark icon={row.mark.icon} color={row.mark.color} size={13} />
                            </span>
                          ) : (
                            row.icon
                          )}
                          <span className="truncate">{row.title}</span>
                          {row.meta && (
                            <span className="ml-auto flex shrink-0 items-center gap-1">
                              {row.meta}
                            </span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                ))}
              </div>
            )}

            {/* The foot of the panel, always the same height. It carries the
                one thing the list cannot say for itself: that the highlighted
                row has a second verb. A button rather than a legend, because
                a pointer that hovered the row to select it is already here. */}
            <div className="flex h-9 items-center justify-between border-t border-hairline px-4">
              <span className="label flex items-center gap-1.5 text-ink-4">
                <Kbd>↵</Kbd> Select
              </span>
              {alt && (
                <button
                  type="button"
                  onClick={alt.run}
                  className="label flex items-center gap-1.5 text-ink-3 transition-colors hover:text-ink"
                >
                  <Kbd>{MOD}</Kbd>
                  <Kbd>↵</Kbd> {alt.label}
                </button>
              )}
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
