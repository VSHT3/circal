/* ------------------------------------------------------------------ *
 * The selected day's moon, in the sidebar or on the dial.
 *
 * The astronomy, in the app's own greyscale: the lit part of the moon and
 * nothing else — no circumference, no dark limb, so a new moon is nothing
 * at all. There was a second register for a while
 * — the disc riding behind a watchmaker's aperture, in night blue with
 * stars — and it was the only chrome in circal that was neither
 * greyscale nor flat. One question, one answer, in this app's voice.
 * ------------------------------------------------------------------ */

import {
  animate,
  motion,
  useMotionValue,
  useReducedMotion,
  useTransform,
  type MotionValue,
} from "motion/react";
import { useEffect, type CSSProperties, type ReactNode } from "react";
import { moonForDay, nextPhase, type MoonPhase } from "@/lib/moon";
import { STEP_MS } from "@/lib/motion";
import type { MoonDetail } from "@/lib/store";
import { THEME_PALETTES, type ThemeName } from "@/lib/theme";
import { daysBetween, startOfDay } from "@/lib/time";

/** The disc, in the drawing's own units. */
const DISC = { c: 50, r: 44 } as const;
const WAXING_HALF = `M ${DISC.c} ${DISC.c - DISC.r} A ${DISC.r} ${DISC.r} 0 0 1 ${DISC.c} ${DISC.c + DISC.r} Z`;
const WANING_HALF = `M ${DISC.c} ${DISC.c - DISC.r} A ${DISC.r} ${DISC.r} 0 0 0 ${DISC.c} ${DISC.c + DISC.r} Z`;

/**
 * The cycle position, eased between days. Unwrapped and always taking the
 * short way round, so stepping from the month's last day to its first runs
 * forward through new moon. A spring rather than a tween: it keeps its
 * velocity when a held arrow key retargets it every few frames, where a
 * restarted curve would stutter.
 */
function useCycle(phase: number): MotionValue<number> {
  const reducedMotion = useReducedMotion();
  const cycle = useMotionValue(phase);

  useEffect(() => {
    const from = cycle.get();
    const to = from + (((((phase - from) % 1) + 1.5) % 1) - 0.5);
    if (reducedMotion) {
      cycle.jump(to);
      return;
    }
    if (to === from) return;
    const run = animate(cycle, to, { type: "spring", visualDuration: STEP_MS / 1000, bounce: 0 });
    return () => run.stop();
  }, [phase, reducedMotion, cycle]);

  return cycle;
}

/**
 * The terminator, drawn rather than masked: a circle of `rx = r|1 − 2k|`
 * over the lit half, filled with the shadow when the moon is a crescent and
 * with the moon when it is gibbous. `k = 0.5` collapses it to nothing,
 * which is exactly the straight edge a quarter moon has.
 *
 * Drawn from the cycle position rather than from `illumination`, so an eased
 * position between two days is a real moon: `1 − 2k = cos 2πφ`.
 */
function Disc({ cycle, theme }: { cycle: MotionValue<number>; theme: ThemeName }) {
  const P = THEME_PALETTES[theme];
  const half = useTransform(cycle, (v) => (v - Math.floor(v) < 0.5 ? WAXING_HALF : WANING_HALF));
  const rx = useTransform(cycle, (v) => DISC.r * Math.abs(Math.cos(2 * Math.PI * v)));
  // The gibbous terminator is lit, the crescent's is shadow: two ellipses of
  // one width with the lit one shown or not, so no transform reads the theme.
  const gibbous = useTransform(cycle, (v) => (Math.cos(2 * Math.PI * v) < 0 ? 1 : 0));
  return (
    <>
      <motion.path d={half} fill={P.moonLit} />
      <motion.ellipse cx={DISC.c} cy={DISC.c} rx={rx} ry={DISC.r} fill={P.void} />
      <motion.ellipse
        cx={DISC.c}
        cy={DISC.c}
        rx={rx}
        ry={DISC.r}
        fill={P.moonLit}
        style={{ opacity: gibbous }}
      />
    </>
  );
}

/**
 * One line of the reading, as wide as the widest text it can ever hold: an
 * invisible `sizer` shares its grid cell. The widget is centred in its tile,
 * so a line that grew and shrank with each day slid the disc sideways.
 */
function Line({
  sizer,
  className,
  style,
  children,
}: {
  sizer: string;
  className: string;
  style?: CSSProperties;
  children: ReactNode;
}) {
  return (
    <span className="grid min-w-0 grid-cols-[minmax(0,1fr)]">
      <span aria-hidden className={`invisible col-start-1 row-start-1 ${className}`} style={style}>
        {sizer}
      </span>
      <span className={`col-start-1 row-start-1 ${className}`} style={style}>
        {children}
      </span>
    </span>
  );
}

/** `full in 3 days`, and the two days that have words of their own. */
function nextPhaseText(day: Date, phase: MoonPhase): string {
  // Whichever of the two is ahead: a waxing moon is on its way to full, a
  // waning one to new. Naming the far one would be counting down to something
  // the picture is currently walking away from.
  const target = phase.waxing ? "full" : "new";
  // Asked from midnight, not from the noon `phase` was read at: the target is
  // after that noon, so at least twelve hours ahead and never inside the hour
  // `nextPhase` treats as already reached.
  const at = nextPhase(startOfDay(day), phase.waxing ? 0.5 : 0);
  const days = daysBetween(day, startOfDay(at));
  if (days <= 0) return `${target} today`;
  if (days === 1) return `${target} tomorrow`;
  return `${target} in ${days} days`;
}

export default function MoonPanel({
  day,
  theme,
  detail = "icon-text",
  compact = false,
  u = 1,
}: {
  day: Date;
  theme: ThemeName;
  /** `icon` drops the words and doubles the disc; `icon-text` keeps both. */
  detail?: MoonDetail;
  compact?: boolean;
  /** Dial-centre units follow the readout; perimeter placement uses pixels. */
  u?: number;
}) {
  const phase = moonForDay(day);
  const percent = Math.round(phase.illumination * 100);
  const next = nextPhaseText(day, phase);
  const words = `${phase.name}, ${percent}% lit, ${next}`;
  const cycle = useCycle(phase.phase);
  // The number counts with the disc instead of fading: any opacity change on
  // every step read as a blink. Same formula as `moonPhase`, so it lands on
  // `percent` exactly.
  const lit = useTransform(cycle, (v) => Math.round(((1 - Math.cos(2 * Math.PI * v)) / 2) * 100));
  const iconOnly = detail === "icon";
  // Twice the size when the words are gone: the disc is then the whole reading,
  // and a crescent at 28px is a hairline.
  const size = (compact ? 28 * u : 62) * (iconOnly ? 2 : 1);

  return (
    <section
      aria-label={iconOnly ? `Moon: ${words}` : "Moon"}
      title={iconOnly ? words : undefined}
      className={
        compact ? "pointer-events-none max-w-full shrink-0" : "flex w-full shrink-0 flex-col gap-2"
      }
    >
      {!compact && !iconOnly && <span className="label text-ink-2">Moon</span>}
      <div className="flex items-center" style={{ gap: compact ? `${8 * u}px` : "12px" }}>
        <svg
          viewBox="0 0 100 100"
          className="shrink-0"
          style={{ width: `${size}px`, height: `${size}px` }}
          role="presentation"
        >
          <Disc cycle={cycle} theme={theme} />
        </svg>
        {!iconOnly && (
          <div className="flex min-w-0 flex-col" style={{ gap: compact ? `${2 * u}px` : "4px" }}>
            <Line
              sizer="Waxing crescent"
              className="label truncate text-ink-2"
              style={
                compact
                  ? { fontSize: `${10 * u}px`, letterSpacing: "0.1em", lineHeight: 1.3 }
                  : undefined
              }
            >
              {phase.name}
            </Line>
            {/* The target is always the nearer of full and new, so never more than 15 days off. */}
            <Line
              sizer="100% · full in 15 days"
              className="caption truncate tabular-nums"
              style={compact ? { fontSize: `${9 * u}px`, lineHeight: 1.3 } : undefined}
            >
              <motion.span>{lit}</motion.span>% · {next}
            </Line>
          </div>
        )}
      </div>
    </section>
  );
}
