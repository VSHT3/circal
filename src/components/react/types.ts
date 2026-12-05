/* Shared prop contracts between the shell (`App.tsx`) and its panels. */

import type { ReactNode, RefObject } from "react";
import type { ThemeName } from "@/lib/theme";
import type { Clock, WeekStart } from "@/lib/time";
import type { CalEvent, Calendar, Occurrence } from "@/lib/events";
import type { Plan, Task, TaskList } from "@/lib/tasks";
import type { LifeRun, LifeStage } from "@/lib/life";
import type { WeekStage } from "@/lib/week";
import type { CountdownTo, DialItem, MoonDetail, Settings, TotalsPosition } from "@/lib/store";
import type { Place } from "@/lib/sun";
import type { QuickAdd, QuickEdit, QuickTask } from "@/lib/quickadd";

export type ViewMode = "day" | "week" | "year" | "life";

/**
 * How ambient was entered, because that is what decides how it leaves. Asked
 * for (`manual`), it stays until it is dismissed — the pointer is how you use
 * a dial, and a mode that fell over at a mouse movement could not be dragged
 * on. Arrived on its own (`auto`), it is a screensaver and leaves like one.
 */
export type AmbientMode = "off" | "manual" | "auto";

/**
 * The view change in progress, and the day it lands on.
 *
 * Read through a ref rather than passed as a value, because it is needed by
 * elements that are *leaving*: the props of a component being removed are
 * frozen at its last render, so nothing in them can name the view that is
 * arriving. Motion resolves a dynamic `exit` variant when the exit starts, and
 * `usePresence` fires then too — both read `.current` and get the truth.
 */
export interface ViewFlow {
  from: ViewMode;
  to: ViewMode;
  /** The selected day *after* the change — which day the zoom is about. */
  day: Date;
  /** Where that day's ring in the week is, as a transform of the whole
   *  panel. Carried here for the same reason the rest of this is: the element
   *  that has to apply it is the dial on its way out. */
  face: ZoomFrame;
}

/**
 * A panel scaled onto a copy of itself somewhere else in the box: a dot on the
 * life grid, or one day's ring in the week, where the scale may pass 1.
 *
 * `dx`/`dy` are a translation of the panel's *centre*, already corrected for
 * whatever `transform-origin` the panel is carrying — the life zoom needs that
 * origin to be its own dot, and the week zoom has to land correctly regardless
 * of it. `App.originPoint` does the arithmetic once, so nothing downstream has
 * to know which of the two is in force.
 */
export interface ZoomFrame {
  scale: number;
  dx: number;
  dy: number;
}

/** Where a draft sits, whether it is all-day, and what colour it is:
 *  everything a face needs to draw an event that is still only in the editor. */
export interface DraftMark {
  start: number;
  /** Exclusive, as everywhere. */
  end: number;
  /** No arc on the dial, exactly as a saved all-day event has none. */
  allDay: boolean;
  /** The event's own override, `""` for "follow the calendar". */
  color: string;
  calendarId: string;
}

/**
 * Which part of a repeating event an edit or a delete lands on. Asked at the
 * moment of committing rather than offered as standing controls, because it is
 * a property of the press, not of the event: a one-off never has to answer it.
 */
export type EditScope = "one" | "future" | "all";

/** What the editor is currently editing: an existing event, or a new draft. */
export interface EditorTarget {
  /** `null` while creating — the event does not exist in the store yet. */
  id: string | null;
  draft: Omit<CalEvent, "id">;
  /** Set for an event pulled from a subscription: somebody else's data. */
  readOnly?: boolean;
  /**
   * The instant of the occurrence the editor was opened from, epoch ms — the
   * one an `EditScope` is measured against. Unset for a fresh draft or an event
   * opened without one; the scope then falls back to the series' own seed,
   * which is the occurrence a bare `openEvent` means.
   */
  occurrenceStart?: number;
  /**
   * The draft was seeded by tapping a received free slot, so its save is only
   * half the transaction: the shell answers it with the reply notice — the
   * event as a link and as an `.ics` — which is what the sender is owed back.
   */
  booking?: boolean;
  /**
   * The draft as the open modal currently has it — where it sits and what
   * colour it is, so a face behind the editor can draw the event that does not
   * exist yet. Unset until the first change, which is why every reader falls
   * back to `draft`.
   *
   * Four fields rather than the whole draft on purpose: this updates on every
   * change in the modal, and a title keystroke must not repaint a ring of 365
   * marks. It lives on the target so that it dies with it — a preview outliving
   * the modal it came from is a mark nothing can clear.
   */
  live?: DraftMark;
}

export interface ShellActions {
  goToday: () => void;
  goDay: (day: Date) => void;
  setView: (view: ViewMode) => void;
  newEvent: () => void;
  /** The task editor over a blank draft, due on the selected day at the same
   *  hour ⌘N would open on: a task and an event are the same question about
   *  a different width, so they must not disagree about when. */
  newTask: () => void;
  newTaskInList: (listId: string) => void;
  newTaskList: (parentId?: string) => void;
  editTaskList: (id: string) => void;
  /** The task editor over an existing task. */
  editTask: (id: string) => void;
  /** Tick a task off, or back on — the store's own toggle, with the shell's
   *  rings-closed gate on top, so a tick from the sidebar and one from the
   *  dial mean the same thing. */
  toggleTask: (id: string) => void;
  /**
   * The drag's keyboard and touch equivalent, and the palette row's alt:
   * plans the task on the selected day at the next quarter hour, at its
   * estimate's length (the default duration when it has none), and toasts
   * where it landed — in drawer mode the column covers the face, so there is
   * nothing to drag onto.
   */
  scheduleTask: (id: string) => void;
  /** Explicitly fill this task's remaining estimate across free gaps, preserving existing blocks. */
  splitTask: (id: string) => void;
  /**
   * The drag itself: a sidebar row picked up, named by id. The row only ever
   * starts it — the dial's window listeners carry the ghost, `App` clears it
   * on release or Escape, and the drop commits through the same plan write
   * `scheduleTask` makes.
   */
  dragTask: (id: string) => void;
  /**
   * The sidebar header's verb: the auto-scheduler run by hand. Same rule as
   * the `autoSchedule` setting's own runs, and it always toasts — even
   * "Nothing to plan", because a verb that says nothing did nothing.
   */
  fillFreeTime: () => void;
  /** A draft over an explicit range on the selected day — the free-time rows. */
  newEventAt: (startMin: number, endMin: number) => void;
  /**
   * A whole event or task from one typed line in ⌘P. It creates and closes —
   * a review step would make a one-line gesture two — so the row that runs it
   * prints the span or deadline first, and undo covers the misfire.
   */
  quickAdd: (spec: QuickAdd | QuickTask) => void;
  /**
   * One typed verb from ⌘P — `move standup to 10`, `push lunch 30m`. The
   * parser resolved which event and where; this is the seam a drag on the arc
   * already commits through, with the shift typed rather than dragged, so a
   * repeating event asks the same scope question in the same card and nothing
   * is written until it is answered.
   */
  quickEdit: (edit: QuickEdit) => void;
  toggleSidebar: () => void;
  /**
   * Chrome away, dial to the window. Not exposed in the top bar: the left
   * group's width is what fixes the date readout's clearance, and this is a
   * mode you leave running rather than one you reach for hourly.
   */
  toggleAmbient: () => void;
  openEvent: (event: CalEvent) => void;
  /**
   * A copy of an event, seeded into an open editor rather than written. The
   * palette cannot say *when*, so an unmodified copy would land under its
   * original and the toast would be the only sign of it — where a ⌘-drag on
   * the arc names the time with the gesture and writes on release.
   */
  duplicateEvent: (event: CalEvent) => void;
  /**
   * "Same as last Tuesday": every event `from` shows, copied onto the
   * selected day as one-offs, in one commit. Written rather than opened in
   * an editor — a whole day cannot be one draft — and the toast counts what
   * landed, since the copies arrive under whatever the day already holds.
   */
  duplicateDay: (from: Date) => void;
  toggleCalendar: (id: string) => void;
  /** The calendar card, empty. Colour is the only category encoding this app
   *  has, so making one is a first-class verb rather than a settings chore. */
  newCalendar: () => void;
  editCalendar: (id: string) => void;
  openPalette: () => void;
  openSettings: () => void;
  setClock: (clock: Clock) => void;
  undo: () => void;
  redo: () => void;
  exportIcs: () => void;
  exportBackup: () => void;
  /** The day or year face onto the clipboard, as a PNG. */
  copyFace: () => void;
  importFile: () => void;
  /** Pull every subscription now, regardless of age. */
  refreshFeeds: () => void;
  /**
   * The next seven days' free time onto the clipboard, as a link — the gaps,
   * never the events, so what does not travel is decided by construction
   * rather than by a filter. See `freeSlots` and `encodeSlots`.
   */
  shareFreeSlots: () => void;
  /**
   * The arrival sweep again, from Settings. Hidden under
   * `prefers-reduced-motion`, where there is nothing for it to play.
   */
  replayIntro: () => void;
}

export interface TopBarProps {
  day: Date;
  view: ViewMode;
  sidebarOpen: boolean;
  /** −1 / +1: a day in day view, a year in year view. */
  onStep: (delta: number) => void;
  /** Which weekday a week starts on — the top bar's own range label follows
   *  it, exactly as the week's rings and the mini-month do. */
  weekStart: WeekStart;
  actions: ShellActions;
}

export interface SidebarProps {
  open: boolean;
  /**
   * `push` puts the column beside the dial and lets the stage shrink around
   * it; `drawer` lays it over the face on a scrim. The shell decides, and it
   * decides by geometry rather than by a breakpoint — see `SIDEBAR_W`.
   */
  mode: "push" | "drawer";
  day: Date;
  now: Date;
  events: CalEvent[];
  calendars: Calendar[];
  /** The task list, for the tasks section and the mini-month's dots — a due
   *  day carries something too. */
  tasks: Task[];
  taskLists: TaskList[];
  defaultCalendar: string;
  /** The viewer's clock, for the rows' printed due times. */
  clock: Clock;
  /** True only when enabled and assigned to the sidebar by the shell. */
  moon: boolean;
  /** The moon's register: disc alone, or disc with the phase's words. */
  moonDetail: MoonDetail;
  /** Which greyscale the moon's two inks come from. */
  theme: ThemeName;
  /** As `TopBarProps.weekStart` — the mini-month's grid and header follow
   *  it too. */
  weekStart: WeekStart;
  actions: ShellActions;
}

export interface TaskEditorProps {
  /** The task being edited, or `null` for a new draft. */
  target: Task | null;
  /** Epoch ms a new draft is due at — the selected day at ⌘N's own hour.
   *  Ignored when `target` is set. */
  seedDue: number;
  calendars: Calendar[];
  taskLists: TaskList[];
  seedListId: string;
  /** The calendar a new draft lands on, `defaultCalendarId`'s answer. */
  defaultCalendar: string;
  clock: Clock;
  onSave: (draft: Omit<Task, "id" | "updatedAt">) => void;
  /** Only reachable when `target` is set. */
  onDelete: () => void;
  /**
   * The Convert verb: this task rebuilt as an event, off the draft on screen.
   * Existing tasks only; the shell builds the `CalEvent` and commits once
   * through `store.convertTask`, so one ⌘Z gives the task back.
   */
  onConvert: (draft: Omit<Task, "id" | "updatedAt">) => void;
  /** Navigation must not save or discard an edited draft. */
  onViewPlan: (plan: Plan) => void;
  onClose: () => void;
}

export interface EventEditorProps {
  target: EditorTarget;
  /**
   * Whole, not field by field. It was `clock` alone until the reminder row
   * needed two more of them — the lead the row inherits and whether
   * reminders are on at all — and this is the panel rule the rest of the app
   * already follows: one prop, nothing for the shell to forward, and the
   * body destructures on its first line so every reader below is unchanged.
   */
  settings: Settings;
  calendars: Calendar[];
  /** `scope` is `"all"` for anything that does not repeat: there is nothing
   *  else it could mean, and the editor does not ask. */
  onSave: (draft: Omit<CalEvent, "id">, scope: EditScope) => void;
  /** Only reachable when `target.id` is set. */
  onDelete: (scope: EditScope) => void;
  /**
   * The draft as the card is showing it, off to the clipboard as a link.
   *
   * The card sends what is on screen rather than what the store holds: the
   * title field and the link cannot be allowed to say two different things,
   * and a link is self-contained, so an edit shared and then abandoned costs
   * nothing. Read-only targets get the verb too — sharing is copying, not
   * editing.
   */
  onShare: (draft: Omit<CalEvent, "id">) => void;
  onClose: () => void;
  /**
   * The draft as it now stands, on every change that could move or recolour it.
   * The shell keeps it on the target as `live` so the face behind the modal can
   * draw the event before it exists — see `EditorTarget.live`.
   */
  onDraftChange: (draft: Omit<CalEvent, "id">) => void;
  /**
   * The Convert verb: this event rebuilt as a task, off the draft on screen —
   * the share verb's own rule about what the card sends. Offered only on an
   * existing, writable event; the shell builds the `Task` and commits once
   * through `store.convertEvent`, so one ⌘Z gives the event back.
   */
  onConvert: (draft: Omit<CalEvent, "id">) => void;
}

export interface CalendarEditorProps {
  /** The calendar being edited, or `null` for one that does not exist yet. */
  target: Calendar | null;
  isDefault: boolean;
  onSetDefault: () => void;
  /**
   * What deleting would cost — how many of your own events it holds, and the
   * calendar they would move to — or `null` when it may not be deleted at all.
   * The last calendar that is not a feed stays, because every new event needs
   * somewhere to be written; a disabled verb with the reason on it is a better
   * answer than a verb that fails.
   */
  removal: { holds: number; into: string } | null;
  /**
   * `settings.remind` and `settings.remindLead`, for the Remind row's inherit
   * option to say what following the settings actually does — `Follow
   * settings · off` rather than a duration a switched-off preference will
   * never fire. Two scalars rather than `settings` whole, `TopBar`'s half of
   * the panel-props rule: a card reading two fields should not re-render on
   * a thirty-eighth changing.
   */
  remind: boolean;
  remindLead: number;
  onSave: (name: string, color: string, icon: string, remindLead: number) => void;
  onDelete: () => void;
  onClose: () => void;
}

export interface TaskListEditorProps {
  target: TaskList | null;
  taskLists: TaskList[];
  seedParentId: string;
  onSave: (name: string, parentId: string, color: string, icon: string) => boolean;
  onDelete: () => void;
  onClose: () => void;
}

export interface ScopeChoicesProps {
  /** The label above the answers: what the press is about to do. */
  heading: string;
  /** Destructive, so the three answers take the danger colour. */
  danger?: boolean;
  onPick: (scope: EditScope) => void;
  onCancel: () => void;
}

export interface ScopeDialogProps extends ScopeChoicesProps {
  /** The event being changed. A gesture is over by the time this appears, so
   *  the card has to say what it is asking about. */
  title: string;
  /** Where the gesture has just put it — the span, in the app's clock. */
  detail: string;
}

export interface YearViewProps {
  year: number;
  /** Ticking, but read at day resolution: the face marks today with a pip. */
  today: Date;
  selected: Date;
  events: CalEvent[];
  calendars: Calendar[];
  /** Whole, as everywhere: the ring reads the two tick channels for the cue a
   *  day makes as the pointer crosses it. */
  settings: Settings;
  /**
   * The life grid's geometry, resolved by the shell — the year ring owns both
   * halves of the unroll and needs to know where its row lands before that
   * grid exists. `null` when there is no life to unroll into, which falls the
   * pair back to a crossfade.
   */
  stage: LifeStage | null;
  flow: RefObject<ViewFlow>;
  /**
   * The event the open editor is about to create, on the days it covers and in
   * the colour it currently carries — the range you dragged stays lit and
   * answers the swatch you are picking, rather than reverting the moment the
   * modal arrives. Both ends inclusive. `null` when there is nothing pending,
   * which includes an existing event: that already has marks on this face, and
   * a second set over them would draw the same event twice.
   */
  pending: { from: Date; to: Date; color: string } | null;
  onSelectDay: (day: Date) => void;
  /**
   * A drag across the ring: an all-day event running `days` days from `from`,
   * both ends inclusive. It is the dial's own ring gesture one scale up — a
   * range of minutes becomes a timed event, a range of days becomes a
   * multi-day one — and the shell turns both into a draft in the editor.
   */
  onCreateSpan: (from: Date, days: number) => void;
  /**
   * The query lighting the ring — the same string the life grid is handed,
   * one face over: `App` holds it face-neutrally now that both grids answer
   * it. `""` when there is nothing to search.
   */
  search: string;
  onClearSearch: () => void;
}

export interface WeekViewProps {
  /**
   * The week's geometry, resolved by the shell — which needs the same layout
   * to know where the dial has to zoom *to* before the week is mounted, the
   * same contract `LifeStage` has. `null` before the panel is measured.
   */
  stage: WeekStage | null;
  /** Ticking. Only today's ring draws an elapsed hairline and the now pip,
   *  so the other six days are indifferent to it. */
  now: Date;
  events: CalEvent[];
  calendars: Calendar[];
  /** The task list — each day's agenda folds plans and due pips in through
   *  `dayAgenda`, the dial's own read path. */
  tasks: Task[];
  /** Whole: the week reads the clock, the arc marks and both tick channels. */
  settings: Settings;
  /** Name a day — which leaves this view for the dial, exactly as the year
   *  ring's click does. */
  onSelectDay: (day: Date) => void;
  /** Open the event under a press that never moved. */
  onOpenEvent: (occ: Occurrence) => void;
  /** A stretch of one ring drawn by dragging along it: minutes of that day,
   *  handed to the same draft the dial's draw opens. */
  onCreate: (startMin: number, endMin: number, on: Date) => void;
  /**
   * An arc carried to a new place: along its ring for the time, across rings
   * for the day. One shift in minutes for both ends, the dial's `onAdjust`,
   * so a repeating event is asked the same scope question.
   */
  onAdjust: (occ: Occurrence, startDeltaMin: number, endDeltaMin: number) => void;
  /** ⌘ held at the press on an arc's body: a copy carried this far, the
   *  original left where it was. The dial's `onDuplicate`. */
  onDuplicate: (occ: Occurrence, deltaMin: number) => void;
  /** ⌘⌫ over an arc, the dial's `onDelete`; the shell refuses a
   *  subscription's occurrence. */
  onDelete: (occ: Occurrence) => void;
  /**
   * The event the open editor is about to create, in the colour it currently
   * carries: the dial's own prop. A timed draft draws as an arc on its day's
   * ring, an all-day one washes the rings of the days it covers, so neither a
   * drawn stretch nor a run of days is thrown away when the modal arrives.
   */
  pending: { start: number; end: number; allDay: boolean; color: string } | null;
  /**
   * Free time received from a link, as absolute spans. Each one is clipped to
   * the seven days and drawn hollow on its ring's outer lane — the whole
   * point of showing it here: a shared week is read at one glance instead of
   * seven arrow presses.
   */
  slots: { start: number; end: number }[] | null;
  /**
   * A tap on one of those slots: the booking half of the exchange. The shell
   * opens a draft covering exactly that gap — through the editor, nothing
   * written until Save — and the save mints the reply the receiver messages
   * back. The week alone offers the tap: on the dial the slot's footprint
   * sits inside the drag annulus, where drawing over the gap already books it.
   */
  onBookSlot: (slot: { start: number; end: number }) => void;
  /**
   * A press dragged across the rings: an all-day event running `days` days
   * from `from`, both ends inclusive — the year ring's and the grid's own
   * gesture, at the one scale that was missing it. The shell turns it into a
   * draft in the editor exactly as it does for the other two faces.
   */
  onCreateSpan: (from: Date, days: number) => void;
  /**
   * Whether a task drag is in flight. A release over one of the rings names
   * that day, answered through `onDropTask`.
   */
  dragging: boolean;
  /** Release of a dragged task over one of the seven rings: plan it on that
   *  ring's day, at the shell's own next-free-quarter rule. */
  onDropTask: (day: Date) => void;
}

export interface LifeViewProps {
  /**
   * The span and the geometry, resolved by the shell — which needs the same
   * layout to know where the dial should land. `null` when there is nothing to
   * draw: no birth date yet, or a panel too small to be a field.
   */
  stage: LifeStage | null;
  flow: RefObject<ViewFlow>;
  /**
   * Whole, at last. The grid reads the birth date, the expectancy, the
   * milestone switch, the loupe's own switch and both tick channels — five
   * fields threaded one at a time is the bargain this file refused everywhere
   * else, and the sixth was the one that made it silly.
   */
  settings: Settings;
  /** Ticking on the minute. The percentage in the strip runs its own second
   *  clock; everything else here changes at midnight or not at all. */
  now: Date;
  selected: Date;
  events: CalEvent[];
  calendars: Calendar[];
  /**
   * The query lighting the grid — what ⌘P has in its box while this view is on
   * screen, or `""`. Every day carrying a matching event keeps its colour and
   * the rest of the life recedes, which is the one question a field of eighty
   * years can answer that no other calendar surface can.
   */
  search: string;
  onClearSearch: () => void;
  /**
   * The event the open editor is about to create, on the days it covers — the
   * year ring's own prop, because a run of days drawn on this field is the
   * same thing drawn on that ring and neither may throw the range away when
   * the modal arrives. Both ends inclusive.
   */
  pending: { from: Date; to: Date; color: string } | null;
  /**
   * A drag across the field, or across the loupe over it: an all-day event
   * running `days` days from `from`, both ends inclusive. Identical to the
   * year ring's, and handed to the same shell function — a range of days is a
   * multi-day event at whatever scale it was drawn.
   */
  onCreateSpan: (from: Date, days: number) => void;
  /**
   * The run under the pointer, held by the *shell* rather than by the view.
   *
   * Escape is why. A drag is the one thing here you can start by accident, so
   * it has to be abandonable — and the shell's own Escape peels the panel, the
   * drawer, the lit grid and then ambient, in that order. A gesture in flight
   * belongs at the front of that list, and the shell can only put it there if
   * it can see one. Dropped to `null` from outside, the field's handlers bail
   * exactly as the dial's do.
   */
  draw: LifeRun | null;
  onDraw: (run: LifeRun | null) => void;
  onSelectDay: (day: Date) => void;
}

export interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  day: Date;
  now: Date;
  view: ViewMode;
  sidebarOpen: boolean;
  ambient: boolean;
  events: CalEvent[];
  calendars: Calendar[];
  /** The selected day's agenda — what the free-time search works against. */
  occurrences: Occurrence[];
  /** The task list — rows through `scoreTask`, primary opens the task card,
   *  alt is Schedule. */
  tasks: Task[];
  actions: ShellActions;
  /**
   * Whole, rather than one prop per field. This panel reached five of them —
   * the clock its rows print times on, the mark inheritance its event rows
   * resolve, the length a quick-add line with no end takes, and the two ends
   * of the working day its free-slot search means by "free" — which is the
   * count `LifeView` converted at, and for the same reason: the sixth would
   * otherwise be another five files to edit.
   */
  settings: Settings;
  /**
   * Every keystroke, while the life view or the year ring is the one behind
   * us — both grids answer a query with `scoreEvent`, one face apart. The
   * shell holds it rather than this panel because the grid outlives the
   * palette: the thread stays lit after ⌘P closes, so it can be read.
   */
  onSearch: (query: string) => void;
}

/**
 * One thing the nine dial positions place: which item it is, where it sits,
 * and what it draws. The shell builds the nodes because it holds the day's
 * events, tasks and calendars; `CenterPanel` only places them.
 */
export interface DialPlacement {
  item: DialItem;
  at: TotalsPosition;
  node: ReactNode;
}

/**
 * A complication on its way to the dial. The shell draws it, but the scale it
 * draws at belongs to the position: `Dial` calls this with the dial's own `u`
 * at `center` and with `WIDGET_U` on the eight outer tiles, so no geometry of
 * the face is spelled a second time outside it.
 */
export interface DialWidget extends Omit<DialPlacement, "node"> {
  node: (u: number) => ReactNode;
}

/**
 * The dial's complications, one interface each. They take the data they read
 * rather than `settings` whole: each is one reading, and the fields it needs
 * are the fields its own sentence names. `u` is the compact drawing's scale,
 * the moon's own.
 */
export interface CountdownWidgetProps {
  events: CalEvent[];
  calendars: Calendar[];
  tasks: Task[];
  now: Date;
  clock: Clock;
  to: CountdownTo;
  u: number;
}

export interface DueTasksWidgetProps {
  tasks: Task[];
  now: Date;
  u: number;
}

export interface StreakWidgetProps {
  events: CalEvent[];
  calendars: Calendar[];
  /** The calendar the streak is counted on; `""` or an unknown id prompts instead. */
  calendarId: string;
  today: Date;
  u: number;
}

/** The one widget that takes `settings`: the hook reads three of its fields. */
export interface WeatherWidgetProps {
  settings: Settings;
  u: number;
}

export interface LightLeftWidgetProps {
  now: Date;
  place: Place | null;
  clock: Clock;
  u: number;
}

/**
 * The whole settings object, rather than one prop per field.
 *
 * Threading them individually meant six files had to change to add a single
 * boolean — this interface re-listed every field of `Settings`, `App.tsx`
 * forwarded each one, and the panel destructured them again. Passing the
 * object is the same bargain already struck for `actions`: one prop, and the
 * shell has nothing to forward.
 */
export interface SettingsPanelProps {
  open: boolean;
  onClose: () => void;
  settings: Settings;
  /**
   * The user's own events, for the one row that is about them rather than
   * about a preference: how many carry a timezone stamp, and the verb that
   * takes it off. `events` and not `visible` — a subscription's zones come
   * from its feed and are not the user's to clear.
   */
  events: CalEvent[];
  calendars: Calendar[];
  actions: ShellActions;
}
