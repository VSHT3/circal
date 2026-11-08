import { describe, expect, it } from "vitest";
import {
  WEEK_DAYS,
  weekDays,
  weekLayout,
  weekRingAt,
  weekRingRadius,
  weekStage,
  weekZoomScale,
} from "@/lib/week";
import { DIAL, VIEW_SIZE } from "@/lib/dial";
import { dayKey } from "@/lib/time";
import { day, show } from "./helpers";

/* --------------------------------- weekDays -------------------------------- */

describe("weekDays", () => {
  it("is seven consecutive local midnights from the Monday given", () => {
    const days = weekDays(day("2026-08-03"));
    expect(days.map(dayKey)).toEqual([
      "2026-08-03",
      "2026-08-04",
      "2026-08-05",
      "2026-08-06",
      "2026-08-07",
      "2026-08-08",
      "2026-08-09",
    ]);
  });

  // Berlin springs forward on 2026-03-29, inside this week. Stepping in
  // milliseconds would put the last two days an hour before midnight, which
  // keys them to the day before.
  it("stays on local midnight through a spring-forward week", () => {
    for (const d of weekDays(day("2026-03-23"))) {
      expect.soft(d.getHours(), show(d)).toBe(0);
      expect.soft(d.getMinutes(), show(d)).toBe(0);
    }
  });
});

/* -------------------------------- weekLayout ------------------------------- */

describe("weekLayout", () => {
  it("nests seven bands inside the scale and outside the hole, first day outermost", () => {
    for (const [w, h] of [
      [1400, 800],
      [390, 700],
      [800, 1200],
    ]) {
      const layout = weekLayout(w, h);
      const radii = Array.from({ length: WEEK_DAYS }, (_, i) => weekRingRadius(layout, i));
      for (let i = 1; i < radii.length; i += 1) {
        expect.soft(radii[i - 1] - radii[i], `${w}x${h}`).toBeCloseTo(layout.band);
      }
      expect.soft(radii[0] + layout.band / 2).toBeCloseTo(layout.outer);
      expect.soft(radii[WEEK_DAYS - 1] - layout.band / 2).toBeCloseTo(layout.inner);
      // The scale's numerals sit outside the rings and inside the box.
      expect.soft(layout.outer).toBeLessThan(layout.size / 2);
      expect.soft(layout.cy - layout.size / 2).toBeGreaterThanOrEqual(0);
      expect.soft(layout.cx + layout.size / 2).toBeLessThanOrEqual(w + 1e-9);
    }
  });

  it("never returns a negative size for a box with no room in it", () => {
    for (const [w, h] of [
      [0, 0],
      [20, 20],
    ]) {
      const layout = weekLayout(w, h);
      expect.soft(layout.size).toBeGreaterThanOrEqual(0);
      expect.soft(layout.band).toBeGreaterThanOrEqual(0);
    }
  });
});

/* -------------------------------- weekRingAt ------------------------------- */

describe("weekRingAt", () => {
  const layout = weekLayout(1400, 800);

  it("is the exact inverse of weekRingRadius, at every angle", () => {
    for (let i = 0; i < WEEK_DAYS; i += 1) {
      const r = weekRingRadius(layout, i);
      for (const deg of [0, 77, 180, 301]) {
        const rad = (deg * Math.PI) / 180;
        const x = layout.cx + r * Math.sin(rad);
        const y = layout.cy - r * Math.cos(rad);
        expect.soft(weekRingAt(layout, x, y), `ring ${i} at ${deg}`).toBe(i);
      }
    }
  });

  it("answers nothing in the hole or past the rim, unless asked to clamp", () => {
    const hole = { x: layout.cx, y: layout.cy + layout.inner / 2 };
    const rim = { x: layout.cx + layout.outer + 5, y: layout.cy };
    expect(weekRingAt(layout, hole.x, hole.y)).toBeNull();
    expect(weekRingAt(layout, rim.x, rim.y)).toBeNull();
    // A drag that left the rings keeps hold of the nearest day.
    expect(weekRingAt(layout, hole.x, hole.y, true)).toBe(WEEK_DAYS - 1);
    expect(weekRingAt(layout, rim.x, rim.y, true)).toBe(0);
  });
});

/* -------------------------------- weekStage -------------------------------- */

describe("weekStage", () => {
  it.each([
    {
      name: "Monday",
      weekStart: 1 as const,
      on: ["2026-08-03", "2026-08-06", "2026-08-09"],
      wants: "2026-08-03",
    },
    {
      name: "Sunday",
      weekStart: 0 as const,
      on: ["2026-08-02", "2026-08-05", "2026-08-08"],
      wants: "2026-08-02",
    },
    {
      name: "Saturday",
      weekStart: 6 as const,
      on: ["2026-08-08", "2026-08-09", "2026-08-11"],
      wants: "2026-08-08",
    },
  ])("starts on the week's $name whichever day of it is selected", ({ weekStart, on, wants }) => {
    // Each row includes a Sunday: under a Monday start it is the trailing
    // edge (2026-08-09), under a Sunday start it is the week's own leading
    // edge (2026-08-02), and under a Saturday start it falls mid-week
    // (2026-08-09) — the day every `getDay()`-based off-by-one lands on.
    for (const selected of on) {
      expect.soft(dayKey(weekStage(day(selected), 1400, 700, weekStart)!.from)).toBe(wants);
    }
  });

  it("is null before the panel has been measured", () => {
    expect(weekStage(day("2026-08-06"), 0, 0, 1)).toBeNull();
  });
});

/* ------------------------------ weekZoomScale ------------------------------ */

describe("weekZoomScale", () => {
  // The zoom's contract: the dial drawn at this scale puts its outer lane
  // exactly on the day's ring. Anything else and the handover visibly jumps.
  it("lands the dial's outer lane on each day's own ring", () => {
    const [w, h] = [1400, 800];
    const layout = weekLayout(w, h);
    for (let i = 0; i < WEEK_DAYS; i += 1) {
      const scale = weekZoomScale(layout, i, w, h);
      const lane = (DIAL.LANE / VIEW_SIZE) * Math.min(w, h) * scale;
      expect.soft(lane, `day ${i}`).toBeCloseTo(weekRingRadius(layout, i));
    }
  });

  it("falls back to 1 rather than dividing by an unmeasured box", () => {
    expect(weekZoomScale(weekLayout(0, 0), 0, 0, 0)).toBe(1);
  });
});
