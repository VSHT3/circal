/* ------------------------------------------------------------------ *
 * The week: seven days, one dial.
 *
 * Each day is a ring, nested at one rotation with the week's first day
 * outermost, so a time is one angle for the whole week. "What is on at two
 * every day" is a read along one spoke, and an hour free all week is a gap
 * through every ring at once. Seven separate faces could only be compared
 * by eye-jumping between circles; see `week.ts` for that history.
 *
 * Pointing at an arc names it in the readout in the hole, the centre
 * panel's place on the day's face. A click opens the arc's event, anywhere
 * else on a ring names that day; a press dragged across rings is a run of
 * whole days, the year ring's and life grid's gesture. Arcs never move
 * here: seven days of drag targets is seven chances to edit the wrong one.
 * ------------------------------------------------------------------ */

import { useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import {
  clipToDay,
  colorOf,
  dayAgenda,
  dayLoad,
  spanLabel,
  statusOf,
  type Calendar,
  type Occurrence,
} from "@/lib/events";
import { weekDays, weekRingAt, weekRingRadius, type WeekLayout } from "@/lib/week";
import { ARC_HAIRLINE, DIAL, angleAt, arcPath, hollowPath, polar } from "@/lib/dial";
import {
  MONTHS,
  WEEKDAYS,
  dayKey,
  daysBetween,
  formatDayRange,
  formatDuration,
  formatTimeShort,
  fromDayKey,
  isSameDay,
  minutesOfDay,
  type Clock,
} from "@/lib/time";
import { MOOD_MS } from "@/lib/motion";
import { THEME_PALETTES, washHex, type ThemePalette } from "@/lib/theme";
import { cue } from "@/lib/feedback";
import { cn } from "@/lib/utils";
import type { WeekViewProps } from "@/components/react/types";
import { GHOST_ALPHA, SLOT_ALPHA } from "./Face";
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
  /** Lanes the day packed into, so its band can share itself among them. */
  lanes: number;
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

/** Radius and stroke of one lane inside a day's band. */
function laneAt(ring: number, band: number, lanes: number, lane: number) {
  const usable = band * LANE_FILL;
  const pitch = usable / Math.max(1, lanes);
  return {
    r: ring + usable / 2 - pitch * (lane + 0.5),
    width: Math.min(pitch * 0.8, band * MAX_STROKE),
  };
}

export default function WeekView({
  stage,
  now,
  selected,
  events,
  calendars,
  tasks,
  settings,
  onSelectDay,
  onOpenEvent,
  pending,
  slots,
  onBookSlot,
  onCreateSpan,
  dragging,
  onDropTask,
}: WeekViewProps) {
  const { clock, theme } = settings;
  const [active, setActive] = useState<Subject | null>(null);
  /** A press, a drag, a release across rings. `key` is the arc the press
   *  began on, so a click that never left it opens that event. */
  const [run, setRun] = useState<{ from: number; to: number; key: string | null } | null>(null);
  const fieldRef = useRef<HTMLDivElement>(null);

  // Keyed by day rather than instant, so the minute tick does not repack
  // seven agendas for a hand that moved a quarter of a degree.
  const fromKey = stage ? dayKey(stage.from) : "";
  const todayKey = dayKey(now);

  // Escape abandons a run in flight, as on the dial and the life grid.
  useHotkeys({ escape: () => setRun(null) }, run !== null);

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
        lanes: timed.reduce((most, occ) => Math.max(most, occ.lane + 1), 1),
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

  if (!stage || week.length === 0) return null;
  const { layout } = stage;
  const P = THEME_PALETTES[theme];

  const subject = active ? week[active.index] : null;
  const peeked =
    active?.key != null ? (week[active.index].all.find((o) => o.key === active.key) ?? null) : null;
  const runRange = run ? ([Math.min(run.from, run.to), Math.max(run.from, run.to)] as const) : null;

  /** Crossing onto a ring is crossing a day, so it makes the year ring's
   *  sound. On entry only: a move along one ring is not a crossing. */
  const enter = (index: number) => {
    if (index === active?.index) return;
    // Functional: an arc's enter can land in the same tick, before this
    // closure's `active` has caught up, and must not be overwritten.
    setActive((prev) => (prev?.index === index ? prev : { index, key: null }));
    cue("slide", { sound: settings.tickSound, haptics: settings.tickHaptics });
  };
  /** Point at one occurrence of a day, or let go of it. Functional, because
   *  leaving one arc for the next ring's fires the leave after the enter. */
  const peek = (index: number, key: string | null) =>
    setActive((prev) => (key === null && prev?.index !== index ? prev : { index, key }));
  /** Whether this occurrence is the one being pointed at; never during a run. */
  const hovered = (index: number, key: string) =>
    !run && active?.index === index && active.key === key;

  const local = (e: ReactPointerEvent) => {
    const rect = fieldRef.current?.getBoundingClientRect();
    return rect ? { x: e.clientX - rect.left, y: e.clientY - rect.top } : null;
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const at = local(e);
    const ring = at && weekRingAt(layout, at.x, at.y);
    if (ring == null) return;
    const key = (e.target as Element).closest("[data-key]")?.getAttribute("data-key") ?? null;
    e.currentTarget.setPointerCapture(e.pointerId);
    setRun({ from: ring, to: ring, key });
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const at = local(e);
    if (!at) return;
    if (run) {
      const ring = weekRingAt(layout, at.x, at.y, true)!;
      if (ring !== run.to) setRun({ ...run, to: ring });
      return;
    }
    const ring = weekRingAt(layout, at.x, at.y);
    if (ring == null) {
      if (active && !(e.target as Element).closest("[data-key]")) setActive(null);
      return;
    }
    enter(ring);
  };
  const onPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    // A dragged task released here names the ring's day, nothing narrower;
    // the shell hears the same release next and puts the row down.
    if (dragging) {
      const at = local(e);
      const ring = at && weekRingAt(layout, at.x, at.y);
      if (ring != null) onDropTask(week[ring].date);
      return;
    }
    if (!run || !runRange) return;
    setRun(null);
    const [lo, hi] = runRange;
    if (lo !== hi) {
      onCreateSpan(week[lo].date, hi - lo + 1);
      return;
    }
    const occ = run.key ? week[lo].all.find((o) => o.key === run.key) : null;
    if (occ) onOpenEvent(occ);
    else onSelectDay(week[lo].date);
  };

  /** The band a day is highlighted with: the run being drawn, the open
   *  editor's draft, or the pointer's day. */
  const wash = (d: WeekDay, i: number): { color: string; opacity: number } | null => {
    if (runRange) {
      return i >= runRange[0] && i <= runRange[1]
        ? { color: P.ghost, opacity: GHOST_ALPHA * 0.2 }
        : null;
    }
    if (pending && d.date >= pending.from && d.date <= pending.to) {
      return { color: pending.color, opacity: 0.22 };
    }
    return active?.index === i ? { color: P.tick, opacity: 0.045 } : null;
  };

  const todayIndex = week.findIndex((d) => d.today);
  const nowAngle = angleAt(minutesOfDay(now), clock);
  const seam = angleAt(0, clock);
  const half = layout.size / 2;

  return (
    <div
      ref={fieldRef}
      className="relative h-full w-full touch-none select-none"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={() => setRun(null)}
      onPointerLeave={() => !run && setActive(null)}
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

        {/* The rings themselves, as one hit area: everywhere on a band is
            its day, so the pointer reads as a control the whole way round. */}
        <circle
          cx={DIAL.C}
          cy={DIAL.C}
          r={(layout.outer + layout.inner) / 2}
          fill="none"
          stroke="transparent"
          strokeWidth={layout.outer - layout.inner}
          pointerEvents="stroke"
          className="cursor-pointer"
        />

        {week.map((d, i) => {
          const ring = weekRingRadius(layout, i);
          const tint = wash(d, i);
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
                  r={laneAt(ring, layout.band, 1, 0).r}
                  width={laneAt(ring, layout.band, 1, 0).width}
                  from={angleAt(slot.start, clock)}
                  to={angleAt(slot.end, clock)}
                  color={P.ghost}
                  onPress={() => slots && onBookSlot(slots[slot.at])}
                />
              ))}
              {d.timed.map((occ) => (
                <Arc
                  key={occ.key}
                  occ={occ}
                  geometry={laneAt(ring, layout.band, d.lanes, occ.lane)}
                  clock={clock}
                  color={
                    statusOf(occ, now) === "past" && !hovered(i, occ.key)
                      ? washHex(theme, colorOf(occ.event, calendars), PAST_LEVEL)
                      : colorOf(occ.event, calendars)
                  }
                  hovered={hovered(i, occ.key)}
                  onPeek={(key) => peek(i, key)}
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
              strokeOpacity={run ? 0.12 : 0.32}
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
          selected={isSameDay(d.date, selected)}
          active={runRange ? i >= runRange[0] && i <= runRange[1] : active?.index === i}
          peeked={active?.index === i ? active.key : null}
          calendars={calendars}
          onFocus={() => enter(i)}
          onBlur={() => setActive(null)}
          onSelect={() => onSelectDay(d.date)}
          onPeek={(key) => peek(i, key)}
        />
      ))}

      <Readout
        layout={layout}
        week={week}
        from={stage.from}
        subject={subject}
        peeked={peeked}
        run={
          runRange && runRange[0] !== runRange[1]
            ? {
                from: week[runRange[0]].date,
                to: week[runRange[1]].date,
                days: runRange[1] - runRange[0] + 1,
              }
            : null
        }
        pending={pending}
        calendars={calendars}
        clock={clock}
      />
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
 * The hour scale outside the rings and the spokes through them. Spokes every
 * three hours, the quarter-turn ones a step brighter: they are what makes a
 * time one line across seven rings rather than seven separate guesses.
 */
function Scale({ layout, clock, P }: { layout: WeekLayout; clock: Clock; P: ThemePalette }) {
  const numeral = layout.size / 2 - 11;
  // Below this the eight three-hour numerals crowd; the four quarters stay.
  const all = layout.size >= 420;
  return (
    <g pointerEvents="none">
      {Array.from({ length: 24 }, (_, h) => {
        const deg = angleAt(h * 60, clock);
        const major = h % 6 === 0;
        return (
          <line
            key={`t${h}`}
            {...endpoints(layout.outer + 6, layout.outer + (major ? 15 : 10), deg)}
            stroke={P.tick}
            strokeOpacity={major ? 0.5 : 0.22}
          />
        );
      })}
      {Array.from({ length: 8 }, (_, q) => {
        const major = q % 2 === 0;
        return (
          <line
            key={`s${q}`}
            {...endpoints(layout.inner, layout.outer, angleAt(q * 180, clock))}
            stroke={P.tick}
            strokeOpacity={major ? 0.09 : 0.05}
          />
        );
      })}
      {Array.from({ length: 8 }, (_, q) => {
        const h = q * 3;
        const major = h % 6 === 0;
        if (!major && !all) return null;
        const { x, y } = polar(numeral, angleAt(h * 60, clock));
        const twelve = h % 12 === 0 ? 12 : h % 12;
        return (
          <text
            key={`n${h}`}
            x={x}
            y={y}
            textAnchor="middle"
            dominantBaseline="central"
            fontSize={major ? 11.5 : 10.5}
            fontWeight={major ? 600 : 450}
            className={major ? "fill-ink-2" : undefined}
            fill={major ? undefined : P.numeralHour}
          >
            {clock === "12h" ? twelve : `${h}`.padStart(2, "0")}
            {clock === "12h" && major && (
              <tspan fontSize={8} dx={1.5} className="fill-ink-3 font-mono">
                {h < 12 ? "AM" : "PM"}
              </tspan>
            )}
          </text>
        );
      })}
    </g>
  );
}

/** One occurrence on its day's ring: the dial's arc at ring scale. A task's
 *  due date is a pip; free time and a ticked plan are hollow, as on the dial. */
function Arc({
  occ,
  geometry: { r, width },
  clock,
  color,
  hovered,
  onPeek,
}: {
  occ: Occurrence;
  geometry: { r: number; width: number };
  clock: Clock;
  color: string;
  hovered: boolean;
  onPeek: (key: string | null) => void;
}) {
  const from = angleAt(occ.startMin, clock);
  const to = angleAt(occ.endMin, clock);
  const w = hovered ? width + 2 : width;
  const inset = ((w / 2 / r) * 180) / Math.PI;
  const pip = Boolean(occ.task) && occ.startMin === occ.endMin;
  const whole = to - from >= 359.999;
  const dot = !pip && !whole && to - from <= 2 * inset;
  const hollow = (!occ.task && occ.event.free) || (Boolean(occ.task) && !pip && occ.done);
  const style = { transition: `stroke-width ${MOOD}` };
  /** Where a pip or a dot sits: the due minute, or the short event's middle. */
  const point = pip ? from : (from + to) / 2;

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
    <g>
      {body}
      <path
        data-key={occ.key}
        d={pip || dot ? arcPath(r, point - 1, point + 1) : arcPath(r, from, to)}
        fill="none"
        stroke="transparent"
        strokeWidth={width + HIT_PAD}
        strokeLinecap="round"
        pointerEvents="stroke"
        className="cursor-pointer"
        onPointerEnter={() => onPeek(occ.key)}
        onPointerLeave={() => onPeek(null)}
      />
    </g>
  );
}

/**
 * Somebody else's free gap, hollow at the outer lane: the dial's `SlotArc`
 * at ring scale. The press books it and never starts a run of days.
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
 * The chip is the day's tab stop. Today is filled, the hand's day; the
 * day the week was opened from wears an outline, which is the day ⌘D
 * returns to. All-day events have no span on a revolution, so they ride in
 * the chip as the mini-month's dots.
 */
function DayChip({
  day,
  index,
  layout,
  seam,
  selected,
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
  selected: boolean;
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
        day.today ? "bg-ink text-void" : "bg-void",
        !day.today && selected && "ring-1 ring-(--ring-40)",
        !day.today && (active || selected ? "text-ink" : "text-ink-3"),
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

/**
 * The readout, in the hole the rings leave: the week at rest, a day under
 * the pointer, an event under it, or the run being dragged. An arc at ring
 * size cannot print its own name, so the name is printed once, here.
 */
function Readout({
  layout,
  week,
  from,
  subject,
  peeked,
  run,
  pending,
  calendars,
  clock,
}: {
  layout: WeekLayout;
  week: WeekDay[];
  from: Date;
  subject: WeekDay | null;
  peeked: Occurrence | null;
  run: { from: Date; to: Date; days: number } | null;
  pending: WeekViewProps["pending"];
  calendars: Calendar[];
  clock: Clock;
}) {
  const head = run
    ? formatDayRange(run.from, run.to)
    : subject
      ? `${WEEKDAYS[subject.date.getDay()]} ${subject.date.getDate()}`
      : pending
        ? formatDayRange(pending.from, pending.to)
        : formatDayRange(from, week[week.length - 1].date);
  const width = layout.inner * 1.6;

  return (
    <div
      className="pointer-events-none absolute flex -translate-x-1/2 -translate-y-1/2 flex-col items-center gap-1.5 text-center"
      style={{ left: layout.cx, top: layout.cy, width }}
    >
      <span className="label max-w-full truncate text-[11px] text-ink-2">{head}</span>
      {run ? (
        <span className="caption tabular-nums">
          {run.days} day{run.days === 1 ? "" : "s"}
        </span>
      ) : pending && !subject ? (
        <span className="caption tabular-nums">
          {daysBetween(pending.from, pending.to) + 1} days
        </span>
      ) : peeked ? (
        <>
          <span className="flex max-w-full items-center gap-1.5">
            <span
              aria-hidden="true"
              className="size-[7px] shrink-0 rounded-full"
              style={{ backgroundColor: colorOf(peeked.event, calendars) }}
            />
            <span className="truncate text-[13px] text-ink">
              {peeked.event.title || "Untitled"}
            </span>
          </span>
          <span className="caption tabular-nums">{when(peeked, clock)}</span>
        </>
      ) : (
        <Load
          count={subject ? subject.count : week.reduce((sum, d) => sum + d.count, 0)}
          booked={subject ? subject.booked : week.reduce((sum, d) => sum + d.booked, 0)}
          free={subject ? subject.free : week.reduce((sum, d) => sum + d.free, 0)}
          roomy={layout.inner >= 90}
        />
      )}
    </div>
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
 * both faces. Two lines where the hole is wide enough, one where it is not.
 */
function Load({
  count,
  booked,
  free,
  roomy,
}: {
  count: number;
  booked: number;
  free: number;
  roomy: boolean;
}) {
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
      {roomy && <span className="text-ink-3">{formatDuration(free)} free</span>}
    </span>
  );
}
