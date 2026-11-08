/* ------------------------------------------------------------------ *
 * The week: seven days, one dial.
 *
 * Each day is a ring, all seven nested in one face at one rotation, the
 * week's first day outermost. Ten o'clock is one angle for the whole week,
 * so comparing Tuesday's morning with Thursday's is a read along one spoke,
 * and an hour free on every day is a gap through all seven rings at once.
 * That is the question the rest of the app cannot answer (⌘Y says how
 * *busy* a day is and never *when*), and nesting answers it by position.
 *
 * It was seven separate faces for several releases, first in one row and
 * then dealt into the biggest grid the box allowed. Neither worked: the
 * faces were comparable only by eye-jumping between circles, two thirds of
 * each was night, and a 4 + 3 grid read as a face that fell off its row.
 *
 * Nothing here touches the DOM. `WeekView` draws what this returns, and the
 * shell resolves the same layout to find where the dial has to zoom *to*
 * before the week is mounted, exactly as `lifeStage` is resolved before the
 * life grid exists.
 * ------------------------------------------------------------------ */

import { DIAL, VIEW_SIZE } from "./dial";
import { addDays, startOfWeek, type WeekStart } from "./time";

export const WEEK_DAYS = 7;

/** Room outside the rings for the hour scale: ticks, then numerals. */
const SCALE = 34;
/** Where the hour numerals sit, in from the square's edge. */
export const WEEK_NUMERAL_INSET = 11;
/**
 * The hole in the middle, as a share of the outer radius. Inner rings are
 * shorter, so an hour there is fewer pixels of arc; past about a third the
 * innermost day's quarter-hour stops being visible, and below it the hole is
 * too small to print the readout's day name in.
 */
const HOLE = 0.36;

export interface WeekLayout {
  /** Side of the square the dial is drawn in, in panel pixels. */
  size: number;
  /** The dial's centre in the panel's content box. */
  cx: number;
  cy: number;
  /** Outer edge of the first day's band and inner edge of the last's. */
  outer: number;
  inner: number;
  /** Radial width of one day's band. */
  band: number;
}

export interface WeekStage {
  /** Local midnight of the week's first day. */
  from: Date;
  layout: WeekLayout;
  /** The whole panel box the layout was resolved against. */
  box: { width: number; height: number };
}

/** The biggest dial the box holds, centred in it. The readout lives in the
 *  dial's hole, where the centre panel sits on the day's own face. */
export function weekLayout(width: number, height: number): WeekLayout {
  const size = Math.max(0, Math.min(width, height));
  const outer = Math.max(0, size / 2 - SCALE);
  const inner = outer * HOLE;
  return {
    size,
    cx: width / 2,
    cy: height / 2,
    outer,
    inner,
    band: (outer - inner) / WEEK_DAYS,
  };
}

/**
 * The week for a day, resolved against a panel box. `null` when the box has
 * not been measured yet: the shell asks for this on its first render, before
 * the `ResizeObserver` has said anything.
 */
export function weekStage(
  day: Date,
  panelWidth: number,
  panelHeight: number,
  weekStart: WeekStart,
): WeekStage | null {
  const box = { width: panelWidth, height: panelHeight };
  if (box.width < 1 || box.height < 1) return null;
  return { from: startOfWeek(day, weekStart), layout: weekLayout(box.width, box.height), box };
}

/** The seven days of the week, in day order. */
export function weekDays(from: Date): Date[] {
  return Array.from({ length: WEEK_DAYS }, (_, i) => addDays(from, i));
}

/** Centre radius of day `index`'s band, the first day outermost. */
export function weekRingRadius(layout: WeekLayout, index: number): number {
  return layout.outer - layout.band * (index + 0.5);
}

/**
 * Which day's band a point in the panel's content box is on, or `null` off
 * the rings. `clamp` answers the nearest band instead, for a drag that has
 * left the rings without leaving the gesture.
 */
export function weekRingAt(layout: WeekLayout, x: number, y: number, clamp = false): number | null {
  if (layout.band <= 0) return null;
  const r = Math.hypot(x - layout.cx, y - layout.cy);
  const index = Math.floor((layout.outer - r) / layout.band);
  if (index >= 0 && index < WEEK_DAYS) return index;
  return clamp ? Math.min(WEEK_DAYS - 1, Math.max(0, index)) : null;
}

/**
 * How far the dial has to shrink so its outermost lane lands on day
 * `index`'s ring: the day zooms out into its own band of the week.
 *
 * The dial fills its panel, so its drawn diameter is the smaller side of the
 * box and its outer lane sits at `DIAL.LANE` of the cropped viewBox's
 * `VIEW_SIZE`.
 */
export function weekZoomScale(
  layout: WeekLayout,
  index: number,
  panelWidth: number,
  panelHeight: number,
): number {
  const dial = Math.min(panelWidth, panelHeight);
  const ring = weekRingRadius(layout, index);
  if (dial <= 0 || ring <= 0) return 1;
  return ring / ((DIAL.LANE / VIEW_SIZE) * dial);
}
