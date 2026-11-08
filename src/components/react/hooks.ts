import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";

import { keyDown, keyUp } from "@/lib/keys";
import { FEED_CHECK_MS, refreshStaleFeeds } from "@/lib/feeds";
import { store } from "@/lib/store";
import { dueReminders, reminderText, titleCountdown } from "@/lib/remind";
import type { CalEvent, Calendar } from "@/lib/events";
import type { Task } from "@/lib/tasks";
import type { Clock } from "@/lib/time";

/**
 * The wall clock, aligned to the boundary of its own period so the readout
 * flips when the system clock does rather than at a random offset after
 * mount. Returns a new `Date` only when the displayed instant changes.
 *
 * The shell asks for a minute. Nothing in the app prints a second, and the
 * alignment is what makes that free rather than a compromise: a 60,000ms tick
 * fires at `:00`, which is the instant every `HH:MM` and every rounded
 * countdown in circal changes. A caller that genuinely needs a finer clock
 * asks for one in the leaf that prints it, so the rest of the tree stays
 * still.
 */
export function useNow(periodMs = 1000): Date {
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    let timer: number;
    const tick = () => {
      setNow(new Date());
      timer = window.setTimeout(tick, periodMs - (Date.now() % periodMs));
    };
    const align = () => {
      // A suspended machine, or a browser that throttled a backgrounded tab's
      // timers, leaves this tick firing late — so the now-hand and every
      // countdown are stale until the next boundary, up to a whole period. On
      // return to the foreground, re-read the clock now and re-arm to the real
      // boundary rather than waiting out the drift.
      window.clearTimeout(timer);
      setNow(new Date());
      timer = window.setTimeout(tick, periodMs - (Date.now() % periodMs));
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") align();
    };
    timer = window.setTimeout(tick, periodMs - (Date.now() % periodMs));
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", align);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", align);
    };
  }, [periodMs]);

  return now;
}

/**
 * Keep the screen awake while `enabled`. Without it the best desk clock on
 * the web goes black after four minutes, which is the difference between a
 * mode and a demo.
 *
 * Re-requested on `visibilitychange`: the platform drops the lock whenever the
 * tab is hidden and never gives it back on its own. Every call is guarded —
 * the API is absent on older Safari and a request is rejected outright in some
 * embedded views, and neither is worth a word to the user.
 */
export function useWakeLock(enabled: boolean) {
  useEffect(() => {
    if (!enabled || !("wakeLock" in navigator)) return;
    let sentinel: WakeLockSentinel | null = null;
    let released = false;

    const request = async () => {
      if (released || document.visibilityState !== "visible") return;
      try {
        sentinel = await navigator.wakeLock.request("screen");
      } catch {
        // Denied, or the document lost visibility mid-request. Either way the
        // screen sleeps, which is what it was going to do anyway.
      }
    };

    const onVisibility = () => {
      if (document.visibilityState === "visible") void request();
    };

    void request();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      released = true;
      document.removeEventListener("visibilitychange", onVisibility);
      void sentinel?.release();
    };
  }, [enabled]);
}

/**
 * Whether the pointer has been still for `afterMs`, while `enabled`. Ambient
 * hides the cursor with it: an arrow parked over a clock is the one piece of
 * chrome the mode cannot remove by not rendering it.
 *
 * Pointer only. A keystroke is how you leave the mode, and a key that both
 * acts and wakes the cursor makes the exit look like a flicker.
 */
export function useIdle(enabled: boolean, afterMs: number): boolean {
  const [idle, setIdle] = useState(false);

  useEffect(() => {
    if (!enabled) {
      setIdle(false);
      return;
    }
    let timer = window.setTimeout(() => setIdle(true), afterMs);
    const wake = () => {
      setIdle(false);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setIdle(true), afterMs);
    };
    window.addEventListener("pointermove", wake);
    window.addEventListener("pointerdown", wake);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("pointermove", wake);
      window.removeEventListener("pointerdown", wake);
    };
  }, [enabled, afterMs]);

  return idle;
}

/**
 * Everything that counts as somebody being there. Wheel and touch are in it
 * because a page can be read for a long time without a pointer moving or a
 * key going down, and scrolling an agenda is not being away from the desk.
 */
const INPUT_EVENTS = ["pointermove", "pointerdown", "keydown", "wheel", "touchstart"] as const;

/**
 * Call `onIdle` once, after `afterMs` without any input at all. `0` is off,
 * which is what the setting stores for "never".
 *
 * The callback rides a ref so that the listeners are hung once per delay
 * rather than once per render — the shell rebuilds this closure every second.
 */
export function useIdleAfter(afterMs: number, onIdle: () => void) {
  const latest = useRef(onIdle);
  useEffect(() => {
    latest.current = onIdle;
  }, [onIdle]);

  useEffect(() => {
    if (afterMs <= 0) return;
    let timer = window.setTimeout(() => latest.current(), afterMs);
    const wake = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => latest.current(), afterMs);
    };
    for (const type of INPUT_EVENTS) window.addEventListener(type, wake, { passive: true });
    return () => {
      window.clearTimeout(timer);
      for (const type of INPUT_EVENTS) window.removeEventListener(type, wake);
    };
  }, [afterMs]);
}

/**
 * Call `onInput` on the next input of any kind, while `enabled`, ignoring
 * anything inside the first `graceMs`.
 *
 * The other half of the timer: a mode that arrived because nobody was there
 * leaves the moment somebody is. Only that half — ambient entered on purpose
 * stays until it is dismissed on purpose, because there the pointer is how
 * you use it.
 *
 * The grace is not politeness. Withdrawing the chrome moves the whole layout
 * under a parked cursor, and a browser reports that as a `pointermove` from a
 * pointer that never went anywhere — so without it the mode would arrive and
 * leave in the same frame, forever.
 */
export function useOnInput(enabled: boolean, onInput: () => void, graceMs = 0) {
  const latest = useRef(onInput);
  useEffect(() => {
    latest.current = onInput;
  }, [onInput]);

  useEffect(() => {
    if (!enabled) return;
    const fire = () => latest.current();
    const arm = window.setTimeout(() => {
      for (const type of INPUT_EVENTS) window.addEventListener(type, fire, { passive: true });
    }, graceMs);
    return () => {
      window.clearTimeout(arm);
      for (const type of INPUT_EVENTS) window.removeEventListener(type, fire);
    };
  }, [enabled, graceMs]);
}

/**
 * The rendered size of an element. The dial is drawn in a 1000-unit viewBox
 * and scaled to fit, so the HTML overlay pinned to its centre needs the same
 * scale factor to stay in proportion with the SVG under it.
 */
export function useElementSize<T extends HTMLElement>(
  square = false,
): [RefObject<T | null>, number, number] {
  const ref = useRef<T>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => {
      const box = entry.contentRect;
      const w = square ? Math.min(box.width, box.height) : box.width;
      const h = square ? w : box.height;
      setSize((previous) => (previous.w === w && previous.h === h ? previous : { w, h }));
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [square]);

  return [ref, size.w, size.h];
}

/**
 * Global shortcuts. `combo` is `"mod+k"`, `"escape"`, `"arrowleft"` …; `mod` is
 * ⌘ on Apple and Ctrl elsewhere. Handlers are skipped while the user is typing,
 * unless the combo carries a modifier — ⌘↵ must still save from inside a field.
 *
 * `shift+` is part of the combo whenever Shift is held, including for a
 * printable key: `e.key` is already `"Z"` rather than `"z"` there, so without
 * it ⇧⌘Z and ⌘Z are the same string and redo silently becomes undo.
 *
 * `enabled` is how a modal switches the shell off. Typing is not the only way
 * to be somewhere else: focus on a button inside the event editor is not
 * typing, so without it ← stepped the day behind an open dialog.
 */
export function useHotkeys(bindings: Record<string, (e: KeyboardEvent) => void>, enabled = true) {
  const latest = useRef(bindings);
  latest.current = bindings;
  const on = useRef(enabled);
  on.current = enabled;

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!on.current) return;
      const mod = e.metaKey || e.ctrlKey;
      const combo = `${mod ? "mod+" : ""}${e.shiftKey ? "shift+" : ""}${e.key.toLowerCase()}`;
      const handler = latest.current[combo];
      if (!handler) return;

      const target = e.target as HTMLElement | null;
      const typing =
        !!target &&
        (target.isContentEditable ||
          target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT");
      if (typing && !mod && e.key !== "Escape") return;

      e.preventDefault();
      handler(e);
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
}

/**
 * What Tab can land on inside a dialog. `:disabled` covers the controls the
 * event editor switches off through its read-only fieldset — a form control
 * inside a disabled fieldset is disabled — and the rect test drops anything
 * a collapsed section has taken off the page. `offsetParent` is no use here:
 * it is null for everything under a `position: fixed` dialog.
 */
const TAB_STOPS =
  'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

function tabStops(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(TAB_STOPS)).filter(
    (el) => el.getClientRects().length > 0,
  );
}

/**
 * The last thing focused outside a dialog — one document listener for every
 * trap rather than one each, because the fact is the document's. A dialog
 * mounted only while it is open (the event editor) has no listener of its own
 * at the moment the button that opens it takes focus, so a per-hook listener
 * misses the one focus it exists to record.
 *
 * Membership is tested against `[role=dialog]` in the DOM rather than against
 * the trap's ref, which is not attached yet when a child autofocuses: React
 * commits a child's autofocus before it attaches the parent's ref, so the ref
 * test recorded the dialog's own first field as the thing that opened it.
 */
let opener: HTMLElement | null = null;
let openerRinged = false;
let watchers = 0;

function onFocusIn(e: FocusEvent) {
  const el = e.target as HTMLElement;
  if (el.closest?.("[role=dialog]")) return;
  opener = el;
  // Whether a ring was up when the dialog opened. A click leaves none, and a
  // dialog a click opened must not hand one back on Escape.
  openerRinged = el.matches?.(":focus-visible") ?? false;
}

/**
 * Focus something without the keyboard's ring.
 *
 * `:focus-visible` is a guess, and every browser guesses "keyboard" for a
 * programmatic focus once any key has been pressed. Two places here move focus
 * with no key behind it: the trap taking its own container, where a ring round
 * the whole sheet names nothing to press, and the restore on close, where the
 * button a pointer clicked would light up for the first time. The mark holds
 * until the element blurs, so the next Tab through it rings as usual.
 *
 * A `data-` mark rather than `focus({ focusVisible: false })`, which says the
 * same thing and which WebKit ignores — and the Mac app is a WKWebView.
 */
export function focusQuietly(el: HTMLElement) {
  el.dataset.focusQuiet = "";
  el.addEventListener("blur", () => delete el.dataset.focusQuiet, { once: true });
  el.focus({ preventScroll: true });
}

/**
 * Hold Tab inside the returned element while `active`, and hand focus back to
 * whatever opened it on the way out.
 *
 * A hook rather than a `<Modal>`, because the three dialogs share this one
 * behaviour and nothing else: the palette is a combobox, the editor a form,
 * settings a two-column sheet. Wrapping all three in one shell would be a
 * fourth layout pretending to be a primitive.
 *
 * Focus only moves in if the dialog has not claimed it already — the palette
 * and the editor autofocus their first field, and pulling that back to the
 * container would undo the thing the ARIA pattern asks for. A dialog with
 * nothing to autofocus carries `tabIndex={-1}` and takes it on the container.
 *
 * The element it is attached to must carry `role="dialog"`: that is how the
 * hook tells a focus arriving from the page behind from one the dialog gave
 * itself, and every caller has it for the assistive tree anyway.
 */
export function useFocusTrap<T extends HTMLElement>(active: boolean): RefObject<T | null> {
  const ref = useRef<T | null>(null);
  useEffect(() => {
    if (watchers++ === 0) document.addEventListener("focusin", onFocusIn);
    return () => {
      if (--watchers === 0) document.removeEventListener("focusin", onFocusIn);
    };
  }, []);

  useEffect(() => {
    const root = ref.current;
    if (!active || !root) return;

    if (!root.contains(document.activeElement)) focusQuietly(root);

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Tab") return;
      const stops = tabStops(root);
      // Nothing to land on: the container is holding focus, and Tab taking it
      // to the page behind is the whole bug.
      if (stops.length === 0) return e.preventDefault();

      const first = stops[0];
      const last = stops[stops.length - 1];
      const at = document.activeElement;
      // Backwards off the first, forwards off the last — and backwards from
      // the container itself, which is not a stop and would otherwise leave.
      const wraps = e.shiftKey ? at === first || at === root : at === last;
      if (!wraps) return;
      e.preventDefault();
      (e.shiftKey ? last : first).focus();
    };
    root.addEventListener("keydown", onKeyDown);

    const back = opener;
    const ringed = openerRinged;
    return () => {
      root.removeEventListener("keydown", onKeyDown);
      // The dialog's own nodes are gone by the time a passive cleanup runs, so
      // focus has usually fallen to `body` — that, or focus still inside, is
      // what "the dialog was holding it" looks like from here. Anything else
      // moved focus deliberately and knows better than this does.
      const at = document.activeElement;
      if (!at || at === document.body || root.contains(at)) {
        // The ring goes back up only if it was up: keyboard opened it, keyboard
        // is being handed it back.
        if (back?.isConnected) {
          if (ringed) back.focus();
          else focusQuietly(back);
        }
      }
    };
  }, [active]);

  return ref;
}

/**
 * The keyboard's own voice, on every field in the app.
 *
 * Listeners on `window` rather than per-input, because "anything being typed"
 * is a property of the document, not of a component: the palette's field, the
 * editor's, the settings panel's and any that arrive later are all covered by
 * one pair, and none of them has to know about sound.
 *
 * Held keys are tracked by `e.code` so a release plays as whatever its press
 * did. The map is a ref, not state — nothing renders from it, and a keystroke
 * that re-rendered the shell would be a very expensive click.
 */
export function useTypingSound(enabled: boolean) {
  const on = useRef(enabled);
  on.current = enabled;

  useEffect(() => {
    const held = new Map<
      string,
      { voice: Parameters<typeof keyUp>[0]["voice"]; rate: number; gain: number }
    >();

    const onKeyDown = (e: KeyboardEvent) => {
      // Bare modifiers make no sound: nothing moved that the user asked to
      // move, and Shift held through a capital would otherwise click twice.
      // A combo is a command rather than typing, and the shell has its own
      // cue for the panels those open.
      if (!on.current || e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return;
      if (MODIFIERS.has(e.key)) return;
      // Auto-repeat is the OS talking, not a key being pressed. A held key was
      // struck once and makes one sound; the repeats are silent, and the
      // release still lands when the finger actually lifts. Rate-limiting them
      // instead was the first attempt and a held arrow still machine-gunned,
      // because a repeat interval of 30 ms clears any floor short enough to
      // pass a fast typist's digraphs.
      if (e.repeat) return;
      if (!isTypingInto(e.target)) return;
      keyDown(e.code, held);
    };
    const onKeyUp = (e: KeyboardEvent) => {
      const struck = held.get(e.code);
      held.delete(e.code);
      if (struck && on.current) keyUp(struck);
    };
    // Blur, not focusout: a field losing focus mid-hold never sees the keyup,
    // and the stale entry would fire on the next press of that key.
    const onBlur = () => held.clear();

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
    };
  }, []);
}

/**
 * Notifications for what is about to start, driven off the shell's minute
 * tick — which is exactly the right clock for this, because a reminder is a
 * statement about a minute and nothing finer would ever be read.
 *
 * Everything about *which* occurrences are due is in `lib/remind.ts` and
 * tested there; this is the external-system half and nothing else: the
 * permission gate, the `Notification` itself, and the set of keys already
 * raised.
 *
 * `fired` is a ref because it must survive every render and no render depends
 * on it. It is belt and braces with the notification's own `tag`, which lets
 * the platform collapse a duplicate: in development React invokes an effect
 * twice, and one alarm arriving twice is the failure people uninstall over.
 */
export function useReminders(options: {
  enabled: boolean;
  now: Date;
  events: CalEvent[];
  calendars: Calendar[];
  tasks: Task[];
  lead: number;
  clock: Clock;
  /** Clicking the notification lands on the event. */
  onOpen: (event: CalEvent) => void;
  /** Clicking a task's notification lands on the task. */
  onOpenTask: (task: Task) => void;
}) {
  const { enabled, now } = options;
  const latest = useRef(options);
  latest.current = options;
  const fired = useRef(new Set<string>());

  useEffect(() => {
    if (!enabled) return;
    // Never `requestPermission` from here: the browsers that matter only
    // honour it inside a user gesture, and the settings switch is that
    // gesture. Unanswered or denied, this does nothing at all.
    if (typeof Notification === "undefined" || Notification.permission !== "granted") return;

    const { events, calendars, tasks, lead, clock, onOpen, onOpenTask } = latest.current;
    // Safe at any size: an occurrence can only come due inside one one-minute
    // window, and every key in here is from a window that has closed.
    if (fired.current.size > 256) fired.current.clear();

    for (const reminder of dueReminders(events, calendars, tasks, now, lead, fired.current)) {
      fired.current.add(reminder.key);
      const { title, body } = reminderText(reminder, clock);
      const note = new Notification(title, { body, tag: reminder.key, icon: "/icon-192.png" });
      note.onclick = () => {
        window.focus();
        if (reminder.event) onOpen(reminder.event);
        else if (reminder.task) onOpenTask(reminder.task);
        note.close();
      };
    }
  }, [now, enabled]);
}

interface ShellWindow {
  __circalShell?: boolean;
}

/**
 * The document title as the reminder that survives a backgrounded tab.
 * `useReminders`' notification needs the browser's permission and is an
 * interruption; this needs neither, so it carries no `settings` switch of
 * its own — a tab title is not a notification, it is the page already open.
 *
 * Rewritten only while the tab is *hidden*. A visible one already has the
 * answer on screen, in the ring and the headline row, and a title repeating
 * it is the same fact twice — the mistake this app's own readouts have
 * already been rewritten once to avoid.
 *
 * **The macOS shell is the exception, and it is not a tab.** There the title
 * is read by the status item (`mac/main.swift`), a strip of menu bar that is
 * on screen whatever is frontmost, so the hidden gate would blank it every
 * time circal came forward and paint it again on the way out — the menu bar
 * flickering as the user switches apps. Nothing is repeated either: the
 * status item is beside the clock, not inside the window. `__circalShell` is
 * the shell saying which surface is reading, the one thing the page cannot
 * infer.
 *
 * The title found on mount is the one restored: on the last occurrence
 * clearing, on the tab coming back to the front, and on unmount, so this
 * hook can never leave the tab wearing a countdown after it stops running.
 */
export function useTitleCountdown(
  events: CalEvent[],
  calendars: Calendar[],
  tasks: Task[],
  now: Date,
) {
  const original = useRef<string | null>(null);
  const [hidden, setHidden] = useState(() => document.visibilityState === "hidden");

  useEffect(() => {
    const onVisibility = () => setHidden(document.visibilityState === "hidden");
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);

  useEffect(() => {
    if (original.current === null) original.current = document.title;
    const always = (window as unknown as ShellWindow).__circalShell === true;
    const countdown = hidden || always ? titleCountdown(events, calendars, tasks, now) : null;
    document.title = countdown ? `${original.current} ${countdown}` : original.current;
    return () => {
      if (original.current !== null) document.title = original.current;
    };
  }, [events, calendars, tasks, now, hidden]);
}

/**
 * An instrument is dragged, not read.
 *
 * Every gesture in this app starts with a press on a face — the dial's ring and
 * arcs, the week's rings, the year ring, the life grid — and without this a press
 * that crosses an hour numeral selects it, so one drag round the dial leaves
 * half the face highlighted in accent blue and the next drag begins by clearing
 * it. Reported from the macOS shell, where a face is all there is to point at.
 *
 * A `selectstart` listener rather than `user-select: none`, which is the obvious
 * answer and does not work: `CSS.supports("user-select", "none")` is **false**
 * in WKWebView — measured, twice — because WebKit still ships the property only
 * under `-webkit-`, and the prefixed declaration does not survive the CSS
 * pipeline either, since Lightning CSS folds it back into the unprefixed form
 * for its own baseline. Between a rule that two build steps disagree about and
 * one listener that every engine honours, the listener is the honest one. It is
 * also the same argument `useTypingSound` makes one screen up: selection, like
 * "is the user typing", is a property of the document rather than of a
 * component, so one pair of listeners covers every surface added later.
 *
 * Fields are the exception, because typing in one means selecting in it: a
 * double-clicked word in a title, a dragged-over time, ⌘A before retyping.
 */
export function useNoDragSelection() {
  useEffect(() => {
    const onSelectStart = (event: Event) => {
      const target = event.target;
      // `closest` rather than a tag test: the target of a selection starting
      // inside a field can be a text node's parent, and every field in this app
      // sits inside a label or a row that would otherwise answer for it.
      if (target instanceof Element && target.closest("input, textarea")) return;
      event.preventDefault();
    };
    document.addEventListener("selectstart", onSelectStart);
    return () => document.removeEventListener("selectstart", onSelectStart);
  }, []);
}

/**
 * Keep the subscriptions from going stale under an open tab.
 *
 * A feed used to be pulled exactly once, in a mount effect, which is right for
 * the launch a phone gives you and wrong for the browser window that has been
 * open since Monday: a mirror that never refreshes stops being a mirror, and
 * the failure is silent — the dial is confidently wrong rather than visibly
 * empty. So the same call is made three ways: once on arrival, on a timer, and
 * whenever the tab comes back to the front. That last one is the important
 * one, because a background tab's timers are throttled to nothing and coming
 * back to it is exactly the moment somebody is about to read the day.
 *
 * It takes no arguments on purpose. `refreshStaleFeeds` decides what is due
 * from `fetchedAt`, and every one of these callbacks outlives the render that
 * made it — so the list has to be read from the store at the moment of asking,
 * or a pull writes a new `calendars` array and the closure that scheduled the
 * next one is holding the old one.
 */
export function useFeedRefresh() {
  useEffect(() => {
    const check = () => void refreshStaleFeeds(store.snapshot().calendars);
    const onVisibility = () => {
      if (document.visibilityState === "visible") check();
    };

    check();
    const timer = window.setInterval(check, FEED_CHECK_MS);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);
}

const MODIFIERS = new Set(["Shift", "Control", "Alt", "Meta", "CapsLock"]);

/**
 * Whether this event is someone typing text. The same test `useHotkeys` makes,
 * minus `SELECT` — a select is arrowed through, not typed into, and it has no
 * text to add a keystroke to.
 */
function isTypingInto(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  if (el.isContentEditable) return true;
  if (el.tagName === "TEXTAREA") return true;
  // A date field is a spinner wearing an input, and `type=range` is a slider:
  // both take keys and neither is typing.
  return (
    el.tagName === "INPUT" &&
    !["date", "range", "checkbox", "radio"].includes((el as HTMLInputElement).type)
  );
}
