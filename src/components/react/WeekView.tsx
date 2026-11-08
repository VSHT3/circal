/* ------------------------------------------------------------------ *
 * The week: seven days, one dial.
 *
 * Each day is a ring, nested at one rotation with the week's first day
 * outermost, so a time is one angle for the whole week. "What is on at two
 * every day" is a read along one spoke, and an hour free all week is a gap
 * through every ring at once. Seven separate faces could only be compared
 * by eye-jumping between circles; see `week.ts` for that history.
 *
 * The dial's own gestures, one ring per day: drag along a ring's empty
 * stretch to draw an event on that day, drag an arc to move it (along its
 * ring for the time, across rings for the day), drag across rings from an
 * empty stretch for a run of whole days. A press that never moves opens
 * the arc under it, or else that day's dial.
 * ------------------------------------------------------------------ */

import {
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import {
  clipToDay,
  colorOf,
  dayAgenda,
  dayLoad,
  inkOn,
  markOf,
  spanLabel,
  statusOf,
  travelMinutes,
  type Calendar,
  type Occurrence,
} from "@/lib/events";
import { weekDays, weekRingAt, weekRingRadius, type WeekLayout } from "@/lib/week";
import {
  ARC_HAIRLINE,
  ARC_LABEL_SIZE,
  DIAL,
  STEP,
  angleAt,
  arcLabel,
  arcPath,
  hollowPath,
  minutesAtPoint,
  polar,
  wrapDelta,
} from "@/lib/dial";
import {
  MINUTES_PER_DAY,
  MONTHS,
  WEEKDAYS,
  addDays,
  dayKey,
  daysBetween,
  formatDayRange,
  formatDuration,
  formatTimeShort,
  fromDayKey,
  minutesOfDay,
  type Clock,
} from "@/lib/time";
import { MOOD_MS } from "@/lib/motion";
import { THEME_PALETTES, washHex, type ThemePalette } from "@/lib/theme";
import { cue, type Cue } from "@/lib/feedback";
import { cn } from "@/lib/utils";
import type { Settings } from "@/lib/store";
import type { WeekViewProps } from "@/components/react/types";
import { GHOST_ALPHA, SLOT_ALPHA, useSvgId } from "./Face";
import { MarkGlyph } from "./ui/icons";
import { useHotkeys } from "./hooks";

/** How far a past arc's colour is washed toward the void: the dial's 0.42
 *  alpha, made opaque so the ring's hairline does not show through it. On the
 *  week it spans whole days, so where you are in the week is where colour
 *  comes up. */
const PAST_LEVEL = 0.42;
/** Share of a band the lanes may fill; the rest is black between days, so two
 *  neighbouring rings never weld into one thick one. */
const LANE_FILL = 0.78;
/** Widest an arc gets as a share of the band, however few lanes it has. */
const MAX_STROKE = 0.55;
/** Extra reach of an arc's hit stroke, in pixels, past its painted width. */
const HIT_PAD = 6;
/** All-day marks printed in a day's chip before the rest become a count. */
const ALL_DAY_SHOWN = 3;
/** Pixels a press travels before it is a drag rather than a click. */
const SLOP = 4;
/** Narrowest stroke an arc name is printed inside: the dial's 11px label
 *  needs about this much paint around it to stay legible. */
const LABEL_STROKE = 13;

const MOOD = `${MOOD_MS}ms ease`;

/** One day of the week, and everything about it the readout needs. */
interface WeekDay {
  date: Date;
  today: boolean;
  /** The whole agenda, for finding what the pointer named. */
  all: Occurrence[];
  /** Timed occurrences, drawn as arcs; all-day ones live in the chip. */
  timed: Occurrence[];
  allDay: Occurrence[];
  /** Per occurrence, how many lanes its overlap cluster packed into: the
   *  band is shared only where events actually overlap, so one clash in the
   *  morning does not thin every arc of the day. */
  lanes: Map<string, number>;
  booked: number;
  /** What the waking window has left, the centre panel's "free". */
  free: number;
  count: number;
  /** Free time received from a link, clipped to this day. `at` is the slot's
   *  place in the payload, so a tap books the original span. */
  slots: { start: number; end: number; at: number }[];
}

/** What the pointer is on: a day, and possibly one occurrence of it. */
interface Subject {
  index: number;
  key: string | null;
}

/**
 * The gesture in flight. `press` is undecided until the pointer travels
 * `SLOP`: from an arc it becomes a move, from an empty stretch a draw along
 * that ring or, if it leaves the ring first, a run of whole days. Sweeps are
 * summed per pointer event with `wrapDelta`, the dial's own reason: two
 * positions on a circle do not say which way round the pointer went.
 */
type Gesture =
  | {
      kind: "press";
      ring: number;
      key: string | null;
      grip: Grip;
      copy: boolean;
      x: number;
      y: number;
      at: number;
    }
  | { kind: "run"; from: number; to: number }
  | { kind: "draw"; ring: number; anchor: number; at: number; sweep: number }
  | {
      kind: "move";
      occ: Occurrence;
      grip: Grip;
      /** ⌘ at the press: the original stays and a copy is carried. */
      copy: boolean;
      from: number;
      ring: number;
      at: number;
      sweep: number;
    };

/** Which part of an arc a press took hold of: the body moves it, an end
 *  resizes it, the dial's own three grips. */
type Grip = "whole" | "start" | "end";

/** How far an end grip reaches into its arc, in pixels; at most a quarter of
 *  a short arc, so a short event still has a middle to carry. */
const GRIP_REACH = 12;

/** Radius and stroke of one lane inside a day's band. */
function laneAt(ring: number, band: number, lanes: number, lane: number) {
  const usable = band * LANE_FILL;
  const pitch = usable / Math.max(1, lanes);
  return {
    r: ring + usable / 2 - pitch * (lane + 0.5),
    width: Math.min(pitch * 0.8, band * MAX_STROKE),
  };
}

/**
 * Lanes per overlap cluster: occurrences chained by overlapping footprints
 * (run-up included, `packLanes`' own measure) share the deepest lane any of
 * them was packed onto; an arc with nothing beside it gets the whole band.
 */
function clusterLanes(timed: Occurrence[]): Map<string, number> {
  const lanes = new Map<string, number>();
  const sorted = [...timed].sort(
    (a, b) => a.startMin - travelMinutes(a) - (b.startMin - travelMinutes(b)),
  );
  let cluster: Occurrence[] = [];
  let until = -Infinity;
  const close = () => {
    const depth = cluster.reduce((most, occ) => Math.max(most, occ.lane + 1), 1);
    for (const occ of cluster) lanes.set(occ.key, depth);
    cluster = [];
  };
  for (const occ of sorted) {
    if (occ.startMin - travelMinutes(occ) >= until) close();
    cluster.push(occ);
    until = Math.max(until, occ.endMin);
  }
  close();
  return lanes;
}

function snap(minutes: number): number {
  return Math.round(minutes / STEP) * STEP;
}

export default function WeekView({
  stage,
  now,
  events,
  calendars,
  tasks,
  settings,
  onSelectDay,
  onOpenEvent,
  onCreate,
  onAdjust,
  pending,
  slots,
  onBookSlot,
  onCreateSpan,
  onDuplicate,
  onDelete,
  dragging,
  onDropTask,
}: WeekViewProps) {
  const { clock, theme } = settings;
  const [active, setActive] = useState<Subject | null>(null);
  const [gesture, setGesture] = useState<Gesture | null>(null);
  const fieldRef = useRef<HTMLDivElement>(null);

  // Keyed by day rather than instant, so the minute tick does not repack
  // seven agendas for a hand that moved a quarter of a degree.
  const fromKey = stage ? dayKey(stage.from) : "";
  const todayKey = dayKey(now);

  // Escape abandons a gesture in flight, as on the dial and the life grid.
  useHotkeys({ escape: () => setGesture(null) }, gesture !== null);

  /** The same `dayAgenda` the dial reads, seven times over, so the lanes a
   *  day packs into are the dial's lanes and the zoom never repacks. */
  const week = useMemo<WeekDay[]>(() => {
    if (!fromKey) return [];
    const waking = { from: settings.wakingFrom, to: settings.wakingTo };
    return weekDays(fromDayKey(fromKey)).map((date) => {
      const { all } = dayAgenda(events, calendars, date, tasks);
      const load = dayLoad(all, waking);
      const timed = all.filter((occ) => !occ.event.allDay);
      return {
        date,
        today: dayKey(date) === todayKey,
        all,
        timed,
        allDay: all.filter((occ) => occ.event.allDay),
        lanes: clusterLanes(timed),
        booked: load?.booked ?? 0,
        free: load?.free ?? waking.to - waking.from,
        count: all.length,
        slots: (slots ?? []).flatMap((span, at) => {
          const arc = clipToDay(span, date);
          return arc && arc.end > arc.start ? [{ ...arc, at }] : [];
        }),
      };
    });
  }, [events, calendars, tasks, slots, fromKey, todayKey, settings.wakingFrom, settings.wakingTo]);

  // ⌘⌫ over an arc deletes it, the dial's own key. The week owns the hover,
  // so it owns the key; the shell refuses a subscription's occurrence.
  const pointed =
    active?.key != null
      ? (week[active.index]?.all.find((o) => o.key === active.key) ?? null)
      : null;
  const deletePointed = () => {
    if (!pointed) return;
    setActive(null);
    onDelete(pointed);
  };
  useHotkeys(
    { "mod+backspace": deletePointed, "mod+delete": deletePointed },
    pointed !== null && gesture === null,
  );

  if (!stage || week.length === 0) return null;
  const { layout } = stage;
  const P = THEME_PALETTES[theme];
  const busy = gesture !== null && gesture.kind !== "press";

  const subject = active ? week[active.index] : null;
  const peeked = pointed;

  /** Anything the week says, in whichever channels the user left on: the
   *  dial's detents at every fifteen-minute step, `slide` when a whole event
   *  or a day moves, `opened` as a draw hands over to the editor. */
  const say = (kind: Cue) =>
    cue(kind, { sound: settings.tickSound, haptics: settings.tickHaptics });

  /** Crossing onto a ring is crossing a day, so it makes the year ring's
   *  sound. On entry only: a move along one ring is not a crossing. */
  const enter = (index: number) => {
    if (index === active?.index) return;
    // Functional: an arc's enter can land in the same tick, before this
    // closure's `active` has caught up, and must not be overwritten.
    setActive((prev) => (prev?.index === index ? prev : { index, key: null }));
    say("slide");
  };
  /** Point at one occurrence of a day, or let go of it. Functional, because
   *  leaving one arc for the next ring's fires the leave after the enter. */
  const peek = (index: number, key: string | null) =>
    setActive((prev) => (key === null && prev?.index !== index ? prev : { index, key }));
  /** Whether this occurrence is the one being pointed at; never mid-gesture. */
  const hovered = (index: number, key: string) =>
    !busy && active?.index === index && active.key === key;

  const local = (e: ReactPointerEvent) => {
    const rect = fieldRef.current?.getBoundingClientRect();
    return rect ? { x: e.clientX - rect.left, y: e.clientY - rect.top } : null;
  };
  /** The minute under a point, snapped: the dial's own inverse, recentred. */
  const minuteAt = (x: number, y: number) =>
    snap(minutesAtPoint(DIAL.C + x - layout.cx, DIAL.C + y - layout.cy, clock)) % MINUTES_PER_DAY;

  /** Whether an arc may be dragged. A subscription's is read-only, and a
   *  clipped piece of a longer event has no ends on this ring to carry. */
  const movable = (occ: Occurrence) =>
    !occ.continuesBefore &&
    !occ.continuesAfter &&
    !calendars.find((c) => c.id === occ.event.calendarId)?.feed;

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const at = local(e);
    const ring = at && weekRingAt(layout, at.x, at.y);
    if (!at || ring == null) return;
    const hit = (e.target as Element).closest("[data-key]");
    const key = hit?.getAttribute("data-key") ?? null;
    const grip = (hit?.getAttribute("data-grip") as Grip | null) ?? "whole";
    const copy = grip === "whole" && (e.metaKey || e.ctrlKey);
    e.currentTarget.setPointerCapture(e.pointerId);
    setGesture({
      kind: "press",
      ring,
      key,
      grip,
      copy,
      x: at.x,
      y: at.y,
      at: minuteAt(at.x, at.y),
    });
    // The grab is a detent too, and the user gesture that lets audio start.
    const occ = key ? week[ring].timed.find((o) => o.key === key) : null;
    say(occ && movable(occ) && grip === "whole" ? "slide" : "step");
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const at = local(e);
    if (!at) return;
    if (!gesture) {
      const ring = weekRingAt(layout, at.x, at.y);
      if (ring == null) {
        if (active && !(e.target as Element).closest("[data-key]")) setActive(null);
        return;
      }
      enter(ring);
      return;
    }
    const ring = weekRingAt(layout, at.x, at.y, true)!;
    const m = minuteAt(at.x, at.y);
    if (gesture.kind === "press") {
      if (Math.hypot(at.x - gesture.x, at.y - gesture.y) < SLOP) return;
      const occ = gesture.key ? week[gesture.ring].timed.find((o) => o.key === gesture.key) : null;
      if (occ && movable(occ)) {
        const { grip, copy } = gesture;
        const base = { kind: "move", occ, grip, copy, from: gesture.ring, at: gesture.at } as const;
        const next = { ...base, ring: gesture.ring, sweep: 0 };
        setGesture(stepMove(next, ring, m));
      } else if (ring !== gesture.ring) {
        setGesture({ kind: "run", from: gesture.ring, to: ring });
        say("slide");
      } else {
        const sweep = wrapDelta(gesture.at, m);
        setGesture({ kind: "draw", ring, anchor: gesture.at, at: m, sweep });
        if (sweep !== 0) say("step");
      }
      return;
    }
    if (gesture.kind === "run") {
      if (ring === gesture.to) return;
      setGesture({ ...gesture, to: ring });
      say("slide");
      return;
    }
    if (gesture.kind === "draw") {
      if (m === gesture.at) return;
      setGesture({ ...gesture, at: m, sweep: gesture.sweep + wrapDelta(gesture.at, m) });
      say("step");
      return;
    }
    const next = stepMove(gesture, ring, m);
    if (next !== gesture) setGesture(next);
  };

  /**
   * One pointer event of a carry or a resize. Only an arc that actually
   * changed place or length clicks; an end pinned at the shortest event the
   * dial allows goes quiet, the dial's own "this is as short as it gets".
   */
  function stepMove(g: Extract<Gesture, { kind: "move" }>, ring: number, m: number) {
    const whole = g.grip === "whole";
    const toRing = whole ? ring : g.from;
    if (m === g.at && toRing === g.ring) return g;
    let sweep = g.sweep + wrapDelta(g.at, m);
    if (g.grip === "start") sweep = Math.min(sweep, g.occ.endMin - STEP - g.occ.startMin);
    if (g.grip === "end") sweep = Math.max(sweep, g.occ.startMin + STEP - g.occ.endMin);
    if (sweep !== g.sweep || toRing !== g.ring) say(whole ? "slide" : "step");
    return { ...g, ring: toRing, at: m, sweep };
  }

  const onPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    // A dragged task released here names the ring's day, nothing narrower;
    // the shell hears the same release next and puts the row down.
    if (dragging) {
      const at = local(e);
      const ring = at && weekRingAt(layout, at.x, at.y);
      if (ring != null) onDropTask(week[ring].date);
      return;
    }
    if (!gesture) return;
    setGesture(null);
    switch (gesture.kind) {
      case "press": {
        const occ = gesture.key ? week[gesture.ring].all.find((o) => o.key === gesture.key) : null;
        if (occ) onOpenEvent(occ);
        else onSelectDay(week[gesture.ring].date);
        return;
      }
      case "run": {
        const lo = Math.min(gesture.from, gesture.to);
        const hi = Math.max(gesture.from, gesture.to);
        if (lo === hi) onSelectDay(week[lo].date);
        else onCreateSpan(week[lo].date, hi - lo + 1);
        return;
      }
      case "draw": {
        const span = drawn(gesture);
        if (span.end - span.start < STEP) {
          onSelectDay(week[gesture.ring].date);
          return;
        }
        say("opened");
        onCreate(span.start, span.end, week[gesture.ring].date);
        return;
      }
      case "move": {
        const { start, end } = carried(gesture);
        const occ = gesture.occ;
        const startDelta = Math.round((start - occ.start.getTime()) / 60_000);
        const endDelta = Math.round((end - occ.end.getTime()) / 60_000);
        if (startDelta === 0 && endDelta === 0) onOpenEvent(occ);
        else if (gesture.copy) onDuplicate(occ, startDelta);
        else onAdjust(occ, startDelta, endDelta);
        return;
      }
    }
  };

  /** A draw's range on its own day, clamped to that day's revolution. */
  function drawn(g: Extract<Gesture, { kind: "draw" }>) {
    const a = g.anchor;
    const b = g.anchor + g.sweep;
    return {
      start: Math.max(0, Math.min(a, b)),
      end: Math.min(MINUTES_PER_DAY, Math.max(a, b)),
    };
  }
  /**
   * Where a carried or resized arc would land, as instants. A carry moves
   * whole days by `addDays` (a day is not always 1440 minutes) and then the
   * sweep along the ring; a resize moves one end by the sweep alone.
   */
  function carried(g: Extract<Gesture, { kind: "move" }>) {
    const start = g.occ.start.getTime();
    const end = g.occ.end.getTime();
    const sweep = g.sweep * 60_000;
    if (g.grip === "start") return { start: start + sweep, end };
    if (g.grip === "end") return { start, end: end + sweep };
    const shift = addDays(g.occ.start, g.ring - g.from).getTime() + sweep - start;
    return { start: start + shift, end: end + shift };
  }

  /** Days washed as a band: the run being drawn, or an all-day draft. */
  const washed = (d: WeekDay, i: number): { color: string; opacity: number } | null => {
    if (gesture?.kind === "run") {
      const lo = Math.min(gesture.from, gesture.to);
      const hi = Math.max(gesture.from, gesture.to);
      return i >= lo && i <= hi ? { color: P.ghost, opacity: GHOST_ALPHA * 0.2 } : null;
    }
    if (!pending?.allDay) return null;
    const from = new Date(pending.start);
    const to = new Date(Math.max(pending.start, pending.end - 1));
    return daysBetween(from, d.date) >= 0 && daysBetween(d.date, to) >= 0
      ? { color: pending.color, opacity: 0.22 }
      : null;
  };

  /** The arc about to exist on a ring: the draw in flight, the event being
   *  carried, or a timed draft in the open editor. */
  const ghosts = (
    d: WeekDay,
    i: number,
  ): { start: number; end: number; color: string; opacity: number }[] => {
    if (gesture?.kind === "draw" && gesture.ring === i) {
      return [{ ...drawn(gesture), color: P.ghost, opacity: GHOST_ALPHA }];
    }
    if (gesture?.kind === "move") {
      const span = clipToDay(carried(gesture), d.date);
      return span ? [{ ...span, color: colorOf(gesture.occ.event, calendars), opacity: 0.9 }] : [];
    }
    if (pending && !pending.allDay && !gesture) {
      const span = clipToDay(pending, d.date);
      return span ? [{ ...span, color: pending.color, opacity: 1 }] : [];
    }
    return [];
  };

  const todayIndex = week.findIndex((d) => d.today);
  const nowAngle = angleAt(minutesOfDay(now), clock);
  const seam = angleAt(0, clock);
  const half = layout.size / 2;

  return (
    <div
      ref={fieldRef}
      className={cn(
        "relative h-full w-full touch-none select-none",
        gesture?.kind === "move" && "cursor-grabbing",
      )}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={() => setGesture(null)}
      onPointerLeave={() => !gesture && setActive(null)}
    >
      <svg
        aria-hidden="true"
        className="absolute overflow-visible"
        style={{ left: layout.cx - half, top: layout.cy - half }}
        width={layout.size}
        height={layout.size}
        // Pixel units centred on the dial's own `C`, so `polar`, `arcPath`
        // and `hollowPath` draw here at screen scale without a second copy.
        viewBox={`${DIAL.C - half} ${DIAL.C - half} ${layout.size} ${layout.size}`}
      >
        <Scale layout={layout} clock={clock} P={P} />

        {/* The rings themselves, as one hit area: an empty stretch of a ring
            is where an event is drawn, so it takes the dial's crosshair. */}
        <circle
          cx={DIAL.C}
          cy={DIAL.C}
          r={(layout.outer + layout.inner) / 2}
          fill="none"
          stroke="transparent"
          strokeWidth={layout.outer - layout.inner}
          pointerEvents="stroke"
          className="cursor-crosshair"
        />

        {week.map((d, i) => {
          const ring = weekRingRadius(layout, i);
          const tint = washed(d, i);
          const lane = laneAt(ring, layout.band, 1, 0);
          return (
            <g key={d.date.getTime()}>
              {tint && (
                <circle
                  cx={DIAL.C}
                  cy={DIAL.C}
                  r={ring}
                  fill="none"
                  stroke={tint.color}
                  strokeOpacity={tint.opacity}
                  strokeWidth={layout.band - 1}
                  pointerEvents="none"
                />
              )}
              <circle
                cx={DIAL.C}
                cy={DIAL.C}
                r={ring}
                fill="none"
                stroke={P.tick}
                strokeOpacity={0.13}
                pointerEvents="none"
              />
              {/* Today's elapsed share, the dial's ramp as a hairline. */}
              {d.today && (
                <path
                  d={arcPath(ring, seam, nowAngle)}
                  fill="none"
                  stroke={P.tick}
                  strokeOpacity={0.35}
                  strokeWidth={1.5}
                  pointerEvents="none"
                />
              )}
              {d.slots.map((slot, s) => (
                <SlotArc
                  key={`${slot.at}:${s}`}
                  r={lane.r}
                  width={lane.width}
                  from={angleAt(slot.start, clock)}
                  to={angleAt(slot.end, clock)}
                  color={P.ghost}
                  onPress={() => slots && onBookSlot(slots[slot.at])}
                />
              ))}
              {d.timed.map((occ) => {
                const lifted =
                  gesture?.kind === "move" && !gesture.copy && gesture.occ.key === occ.key;
                const color = colorOf(occ.event, calendars);
                const hot = hovered(i, occ.key);
                return (
                  <Arc
                    key={occ.key}
                    occ={occ}
                    geometry={laneAt(ring, layout.band, d.lanes.get(occ.key) ?? 1, occ.lane)}
                    clock={clock}
                    color={
                      statusOf(occ, now) === "past" && !hot
                        ? washHex(theme, color, PAST_LEVEL)
                        : color
                    }
                    lifted={lifted}
                    movable={movable(occ)}
                    hovered={hot}
                    settings={settings}
                    calendars={calendars}
                    onPeek={(key) => peek(i, key)}
                  />
                );
              })}
              {ghosts(d, i).map((g, n) => (
                <Ghost
                  key={n}
                  r={lane.r}
                  width={lane.width}
                  from={angleAt(g.start, clock)}
                  to={angleAt(g.end, clock)}
                  color={g.color}
                  opacity={g.opacity}
                />
              ))}
            </g>
          );
        })}

        {/* Now, as one spoke through the whole week, the today ring's pip
            on it: every other day is read against the same instant. */}
        {todayIndex >= 0 && (
          <g pointerEvents="none">
            <line
              {...endpoints(layout.inner - 4, layout.outer + 4, nowAngle)}
              stroke={P.tick}
              strokeOpacity={busy ? 0.12 : 0.32}
              strokeWidth={1}
            />
            <circle
              {...centre(polar(weekRingRadius(layout, todayIndex), nowAngle))}
              r={3}
              fill={P.accent}
            />
          </g>
        )}
      </svg>

      {week.map((d, i) => (
        <DayChip
          key={d.date.getTime()}
          day={d}
          index={i}
          layout={layout}
          seam={seam}
          active={
            gesture?.kind === "run"
              ? i >= Math.min(gesture.from, gesture.to) && i <= Math.max(gesture.from, gesture.to)
              : active?.index === i
          }
          peeked={active?.index === i ? active.key : null}
          calendars={calendars}
          onFocus={() => enter(i)}
          onBlur={() => setActive(null)}
          onSelect={() => onSelectDay(d.date)}
          onPeek={(key) => peek(i, key)}
        />
      ))}

      <Readout layout={layout}>
        {readout({
          week,
          from: stage.from,
          subject,
          peeked,
          gesture,
          drawn,
          carried,
          calendars,
          clock,
        })}
      </Readout>
    </div>
  );
}

function centre(p: { x: number; y: number }) {
  return { cx: p.x, cy: p.y };
}

function endpoints(from: number, to: number, deg: number) {
  const a = polar(from, deg);
  const b = polar(to, deg);
  return { x1: a.x, y1: a.y, x2: b.x, y2: b.y };
}

/**
 * The day dial's scale, set outside the rings: half-hour ticks with the four
 * cardinals heavier, all twenty-four hours with the four the face is
 * navigated by in bold ink, and AM/PM under those on a twelve-hour face.
 * Four faint spokes carry the cardinals in through the rings.
 */
function Scale({ layout, clock, P }: { layout: WeekLayout; clock: Clock; P: ThemePalette }) {
  const tickIn = layout.outer + 5;
  const numeral = layout.outer + 25;
  // Twenty-four numerals crowd a phone's ring; the twenty light ones step
  // back to every other hour there, the four bold ones always stay.
  const every = layout.size >= 520 ? 1 : 2;
  const ticks = [];
  for (let i = 0; i < 48; i += 1) {
    const deg = angleAt(i * 30, clock);
    const cardinal = i % 12 === 0;
    const hour = i % 2 === 0;
    ticks.push(
      <line
        key={`t${i}`}
        {...endpoints(tickIn, tickIn + (cardinal ? 11 : hour ? 8 : 4), deg)}
        stroke={P.tick}
        strokeOpacity={cardinal ? 0.6 : hour ? 0.26 : 0.13}
        strokeWidth={cardinal ? 1.6 : 1}
        strokeLinecap="round"
      />,
    );
  }
  return (
    <g pointerEvents="none">
      {ticks}
      {[0, 6, 12, 18].map((h) => (
        <line
          key={`s${h}`}
          {...endpoints(layout.inner, layout.outer, angleAt(h * 60, clock))}
          stroke={P.tick}
          strokeOpacity={0.07}
        />
      ))}
      {Array.from({ length: 24 }, (_, h) => {
        const major = h % 6 === 0;
        if (!major && h % every !== 0) return null;
        const { x, y } = polar(numeral, angleAt(h * 60, clock));
        const twelve = h % 12 === 0 ? 12 : h % 12;
        const meridiem = clock === "12h" && major;
        return (
          <g key={`n${h}`}>
            <text
              x={x}
              y={meridiem ? y - 4 : y}
              textAnchor="middle"
              dominantBaseline="central"
              fontSize={major ? 15 : 10.5}
              fontWeight={major ? 600 : 450}
              letterSpacing={major ? "-0.02em" : undefined}
              className={major ? "fill-ink" : undefined}
              fill={major ? undefined : P.numeralHour}
            >
              {clock === "12h" ? twelve : major ? `${h}`.padStart(2, "0") : h}
            </text>
            {meridiem && (
              <text
                x={x}
                y={y + 8}
                textAnchor="middle"
                dominantBaseline="central"
                fontSize={7.5}
                fontWeight={500}
                letterSpacing="0.06em"
                className="fill-ink-2 font-mono"
              >
                {h < 12 ? "AM" : "PM"}
              </text>
            )}
          </g>
        );
      })}
    </g>
  );
}

/**
 * One occurrence on its day's ring: the dial's arc at ring scale, its name
 * inside the stroke where the stroke can hold one. A task's due date is a
 * pip; free time and a ticked plan are hollow, as on the dial.
 */
function Arc({
  occ,
  geometry: { r, width },
  clock,
  color,
  lifted,
  movable,
  hovered,
  settings,
  calendars,
  onPeek,
}: {
  occ: Occurrence;
  geometry: { r: number; width: number };
  clock: Clock;
  color: string;
  /** Being carried: the ghost at the destination stands in for it. */
  lifted: boolean;
  movable: boolean;
  hovered: boolean;
  settings: Settings;
  calendars: Calendar[];
  onPeek: (key: string | null) => void;
}) {
  const labelId = useSvgId("week-label");
  const from = angleAt(occ.startMin, clock);
  const to = angleAt(occ.endMin, clock);
  const w = hovered ? width + 2 : width;
  const inset = ((w / 2 / r) * 180) / Math.PI;
  const pip = Boolean(occ.task) && occ.startMin === occ.endMin;
  const whole = to - from >= 359.999;
  const dot = !pip && !whole && to - from <= 2 * inset;
  const hollow = (!occ.task && occ.event.free) || (Boolean(occ.task) && !pip && occ.done);
  const style = { transition: `stroke-width ${MOOD}, opacity ${MOOD}` };
  /** Where a pip or a dot sits: the due minute, or the short event's middle. */
  const point = pip ? from : (from + to) / 2;
  /** The end grips, the dial's construction at ring scale: they reach
   *  `GRIP_REACH` in (at most a quarter of the arc) and hang their round caps
   *  past the tips. A pip, a dot and a read-only arc have none. */
  const sweepLength = (((to - from) * Math.PI) / 180) * r;
  const reach = Math.min(GRIP_REACH, sweepLength / 4);
  const gripWidth = Math.min(width + HIT_PAD, reach * 2);
  const grips =
    movable && !pip && !dot && !whole
      ? {
          width: gripWidth,
          deg: Math.max(((reach - gripWidth / 2) / r) * (180 / Math.PI), 0.001),
        }
      : null;
  const mode = settings.arcLabels;
  const mark = markOf(occ.event, calendars, settings.inheritMarks);
  const label =
    pip || dot || width < LABEL_STROKE || mode === "off"
      ? null
      : arcLabel(r, from, to, occ.event.title, mark);
  const labelShown = mode === "always" || hovered;
  const ink = hollow ? color : inkOn(color);

  let body;
  if (pip || dot) {
    body = (
      <circle
        {...centre(polar(r, point))}
        r={pip ? w * 0.42 : w / 2}
        fill={hollow ? "none" : color}
        stroke={hollow ? color : "none"}
        strokeWidth={ARC_HAIRLINE}
        style={style}
      />
    );
  } else if (hollow) {
    body = (
      <path
        d={hollowPath(r, whole ? from : from + inset, whole ? to : to - inset, w)}
        fill="none"
        stroke={color}
        strokeWidth={ARC_HAIRLINE}
        style={style}
      />
    );
  } else {
    body = (
      <path
        d={arcPath(r, whole ? from : from + inset, whole ? to : to - inset)}
        fill="none"
        stroke={color}
        strokeWidth={w}
        strokeLinecap={whole ? "butt" : "round"}
        style={style}
      />
    );
  }

  return (
    <g opacity={lifted ? 0.25 : 1} style={{ transition: `opacity ${MOOD}` }}>
      {body}
      {label && (
        <g
          opacity={labelShown ? 1 : 0}
          pointerEvents="none"
          style={{ transition: `opacity ${MOOD}` }}
        >
          <defs>
            <path id={labelId} d={label.d} />
          </defs>
          {label.mark && (
            <g
              transform={`translate(${label.mark.x} ${label.mark.y}) rotate(${label.mark.rotate})`}
            >
              <MarkGlyph icon={mark} color={ink} size={label.mark.size} />
            </g>
          )}
          <text
            className="font-mono"
            fill={ink}
            fontSize={ARC_LABEL_SIZE}
            fontWeight={600}
            letterSpacing="0.01em"
          >
            <textPath
              href={`#${labelId}`}
              startOffset={`${label.startOffset}%`}
              textAnchor="middle"
            >
              {label.text}
            </textPath>
          </text>
        </g>
      )}
      {/* The body, butt-capped so the grips' round caps own the tips: the
          pointer says "resize" on an end before it says "move". */}
      <path
        data-key={occ.key}
        data-grip="whole"
        d={pip || dot ? arcPath(r, point - 1, point + 1) : arcPath(r, from, to)}
        fill="none"
        stroke="transparent"
        strokeWidth={width + HIT_PAD}
        strokeLinecap={grips ? "butt" : "round"}
        pointerEvents="stroke"
        className={movable ? "cursor-grab" : "cursor-pointer"}
        onPointerEnter={() => onPeek(occ.key)}
        onPointerLeave={() => onPeek(null)}
      />
      {grips &&
        (["start", "end"] as const).map((grip) => (
          <path
            key={grip}
            data-key={occ.key}
            data-grip={grip}
            d={
              grip === "start" ? arcPath(r, from, from + grips.deg) : arcPath(r, to - grips.deg, to)
            }
            fill="none"
            stroke="transparent"
            strokeWidth={grips.width}
            strokeLinecap="round"
            pointerEvents="stroke"
            className="cursor-ew-resize"
            onPointerEnter={() => onPeek(occ.key)}
            onPointerLeave={() => onPeek(null)}
          />
        ))}
    </g>
  );
}

/** The arc about to exist: a draw in flight in ghost white, a carried event
 *  or the open editor's draft in its own colour. A zero sweep is a dot. */
function Ghost({
  r,
  width,
  from,
  to,
  color,
  opacity,
}: {
  r: number;
  width: number;
  from: number;
  to: number;
  color: string;
  opacity: number;
}) {
  const inset = ((width / 2 / r) * 180) / Math.PI;
  const whole = to - from >= 359.999;
  if (to - from <= 2 * inset) {
    return (
      <circle
        {...centre(polar(r, (from + to) / 2))}
        r={width / 2}
        fill={color}
        opacity={opacity}
        pointerEvents="none"
      />
    );
  }
  return (
    <path
      d={arcPath(r, whole ? from : from + inset, whole ? to : to - inset)}
      fill="none"
      stroke={color}
      strokeOpacity={opacity}
      strokeWidth={width}
      strokeLinecap={whole ? "butt" : "round"}
      pointerEvents="none"
    />
  );
}

/**
 * Somebody else's free gap, hollow at the outer lane: the dial's `SlotArc`
 * at ring scale. The press books it and never starts a gesture.
 */
function SlotArc({
  r,
  width,
  from,
  to,
  color,
  onPress,
}: {
  r: number;
  width: number;
  from: number;
  to: number;
  color: string;
  onPress: () => void;
}) {
  const [hover, setHover] = useState(false);
  const inset = ((width / 2 / r) * 180) / Math.PI;
  const whole = to - from >= 359.999;
  return (
    <g>
      <path
        d={hollowPath(r, whole ? from : from + inset, whole ? to : to - inset, width)}
        fill="none"
        stroke={color}
        strokeOpacity={SLOT_ALPHA}
        strokeWidth={hover ? ARC_HAIRLINE * 2 : ARC_HAIRLINE}
        pointerEvents="none"
      />
      <path
        d={arcPath(r, from, to)}
        fill="none"
        stroke="transparent"
        strokeWidth={width + HIT_PAD * 2}
        pointerEvents="stroke"
        className="cursor-pointer"
        onPointerEnter={() => setHover(true)}
        onPointerLeave={() => setHover(false)}
        onPointerDown={(e) => e.stopPropagation()}
        onPointerUp={(e) => e.stopPropagation()}
        onClick={onPress}
      />
    </g>
  );
}

/**
 * A day's name, on its ring at the midnight seam where the ring begins and
 * ends: on the 24-hour face that is the top, on the twelve-hour one the
 * bottom, and either way the hours least likely to hold an arc.
 *
 * The chip is the day's tab stop. Today is filled, the hand's day. All-day
 * events have no span on a revolution, so they ride in the chip as the
 * mini-month's dots.
 */
function DayChip({
  day,
  index,
  layout,
  seam,
  active,
  peeked,
  calendars,
  onFocus,
  onBlur,
  onSelect,
  onPeek,
}: {
  day: WeekDay;
  index: number;
  layout: WeekLayout;
  seam: number;
  active: boolean;
  peeked: string | null;
  calendars: Calendar[];
  onFocus: () => void;
  onBlur: () => void;
  onSelect: () => void;
  onPeek: (key: string | null) => void;
}) {
  const p = polar(weekRingRadius(layout, index), seam);
  const height = Math.max(12, Math.min(18, layout.band - 2));
  const small = layout.band < 16;
  const shown = day.allDay.slice(0, small ? 1 : ALL_DAY_SHOWN);
  const rest = day.allDay.length - shown.length;
  const date = day.date;
  return (
    <button
      type="button"
      className={cn(
        // The ring under it is the pointer's way in; the chip is the
        // keyboard's, so it lets the pointer through to the ring.
        "pointer-events-none absolute flex -translate-x-1/2 -translate-y-1/2 items-center gap-1 rounded-full px-1.5 whitespace-nowrap outline-none",
        "transition-colors focus-visible:ring-1 focus-visible:ring-(--ring-40)",
        day.today ? "bg-ink text-void" : cn("bg-void", active ? "text-ink" : "text-ink-3"),
      )}
      style={{ left: layout.cx + p.x - DIAL.C, top: layout.cy + p.y - DIAL.C, height }}
      aria-label={`${WEEKDAYS[date.getDay()]}, ${MONTHS[date.getMonth()]} ${date.getDate()}, ${
        day.count === 1 ? "1 event" : `${day.count} events`
      }`}
      onFocus={onFocus}
      onBlur={onBlur}
      // The keyboard's click only: a pointer press is the ring's gesture,
      // which a dot's own press joins by carrying its `data-key`.
      onClick={(e) => e.detail === 0 && onSelect()}
    >
      <span className={cn("label leading-none", small ? "text-[8.5px]" : "text-[10px]")}>
        {WEEKDAYS[date.getDay()].slice(0, small ? 1 : 3)} {date.getDate()}
      </span>
      {shown.map((occ) => (
        <span
          key={occ.key}
          data-key={occ.key}
          className="pointer-events-auto size-[6px] shrink-0 cursor-pointer rounded-full transition-transform"
          style={{
            backgroundColor: colorOf(occ.event, calendars),
            transform: peeked === occ.key ? "scale(1.4)" : undefined,
          }}
          onPointerEnter={() => onPeek(occ.key)}
          onPointerLeave={() => onPeek(null)}
        />
      ))}
      {rest > 0 && <span className="text-[9px] leading-none opacity-70">+{rest}</span>}
    </button>
  );
}

/** The hole the rings leave, the centre panel's place on the day's face. */
function Readout({ layout, children }: { layout: WeekLayout; children: ReactNode }) {
  return (
    <div
      className="pointer-events-none absolute flex -translate-x-1/2 -translate-y-1/2 flex-col items-center gap-1.5 text-center"
      style={{ left: layout.cx, top: layout.cy, width: layout.inner * 1.6 }}
    >
      {children}
    </div>
  );
}

/**
 * What the hole says: the gesture in flight first (the range being drawn,
 * where the carried event lands, the run of days), then the event under the
 * pointer, then its day, then the week. An arc at ring size cannot print a
 * whole name and time, so they are printed once, here.
 */
function readout({
  week,
  from,
  subject,
  peeked,
  gesture,
  drawn,
  carried,
  calendars,
  clock,
}: {
  week: WeekDay[];
  from: Date;
  subject: WeekDay | null;
  peeked: Occurrence | null;
  gesture: Gesture | null;
  drawn: (g: Extract<Gesture, { kind: "draw" }>) => { start: number; end: number };
  carried: (g: Extract<Gesture, { kind: "move" }>) => { start: number; end: number };
  calendars: Calendar[];
  clock: Clock;
}) {
  const dayName = (d: Date) => `${WEEKDAYS[d.getDay()]} ${d.getDate()}`;
  const head = (text: string) => (
    <span className="label max-w-full truncate text-[11px] text-ink-2">{text}</span>
  );
  const at = (d: Date, minutes: number) =>
    formatTimeShort(new Date(d.getTime() + minutes * 60_000), clock);

  if (gesture?.kind === "run") {
    const lo = Math.min(gesture.from, gesture.to);
    const hi = Math.max(gesture.from, gesture.to);
    return (
      <>
        {head(formatDayRange(week[lo].date, week[hi].date))}
        <span className="caption tabular-nums">{hi - lo + 1} days</span>
      </>
    );
  }
  if (gesture?.kind === "draw") {
    const span = drawn(gesture);
    const day = week[gesture.ring].date;
    return (
      <>
        {head(dayName(day))}
        <span className="caption tabular-nums">
          {at(day, span.start)} – {at(day, span.end)} · {formatDuration(span.end - span.start)}
        </span>
      </>
    );
  }
  if (gesture?.kind === "move") {
    const span = carried(gesture);
    const start = new Date(span.start);
    const end = new Date(span.end);
    return (
      <>
        {head(dayName(start))}
        <Named occ={gesture.occ} calendars={calendars} />
        <span className="caption tabular-nums">
          {formatTimeShort(start, clock)} – {formatTimeShort(end, clock)}
        </span>
      </>
    );
  }
  if (peeked && subject) {
    return (
      <>
        {head(dayName(subject.date))}
        <Named occ={peeked} calendars={calendars} />
        <span className="caption tabular-nums">{when(peeked, clock)}</span>
      </>
    );
  }
  const total = (pick: (d: WeekDay) => number) =>
    subject ? pick(subject) : week.reduce((sum, d) => sum + pick(d), 0);
  return (
    <>
      {head(subject ? dayName(subject.date) : formatDayRange(from, week[week.length - 1].date))}
      <Load
        count={total((d) => d.count)}
        booked={total((d) => d.booked)}
        free={total((d) => d.free)}
      />
    </>
  );
}

function Named({ occ, calendars }: { occ: Occurrence; calendars: Calendar[] }) {
  return (
    <span className="flex max-w-full items-center gap-1.5">
      <span
        aria-hidden="true"
        className="size-[7px] shrink-0 rounded-full"
        style={{ backgroundColor: colorOf(occ.event, calendars) }}
      />
      <span className="truncate text-[13px] text-ink">{occ.event.title || "Untitled"}</span>
    </span>
  );
}

/** When the pointed-at occurrence is, in the voice the rest of the app uses:
 *  a task is one instant, an all-day event has none, and a day of a longer
 *  span says which day it is rather than a clock time from three days ago. */
function when(occ: Occurrence, clock: Clock): string {
  if (occ.task && occ.start.getTime() === occ.end.getTime())
    return `${formatTimeShort(occ.start, clock)} DUE`;
  const span = spanLabel(occ);
  if (occ.event.allDay) return span ?? "All day";
  const times = `${formatTimeShort(occ.start, clock)} – ${formatTimeShort(occ.end, clock)}`;
  return span ? `${span} · ${times}` : `${times} · ${formatDuration(occ.endMin - occ.startMin)}`;
}

/**
 * The rest mood of the readout: what the day, or with no day under the
 * pointer the week, is made of. The booked/free pair is the centre panel's
 * totals line (`dayLoad`, same two windows), so "free" means one thing on
 * both faces.
 */
function Load({ count, booked, free }: { count: number; booked: number; free: number }) {
  return (
    <span className="caption flex flex-col items-center tabular-nums">
      <span>
        {count === 0 ? "Nothing" : count === 1 ? "1 event" : `${count} events`}
        {booked > 0 && (
          <>
            <span className="text-ink-4"> · </span>
            {formatDuration(booked)} booked
          </>
        )}
      </span>
      <span className="text-ink-3">{formatDuration(free)} free</span>
    </span>
  );
}
