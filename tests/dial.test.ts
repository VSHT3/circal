import { describe, expect, it } from "vitest";
import "./helpers";
import {
  ARC_HAIRLINE,
  ARC_LABEL_SIZE,
  DIAL,
  adjacentArcs,
  angleAt,
  arcLabel,
  arcPath,
  capInset,
  hollowPath,
  joinedArcPath,
  minutesAtPoint,
  polar,
  seamTrim,
  travelDots,
  wrapDelta,
} from "@/lib/dial";
import { MINUTES_PER_DAY } from "@/lib/time";

/* -------------------------- angleAt / minutesAtPoint ------------------------- */

describe("angleAt and minutesAtPoint are exact inverses", () => {
  // The whole drag-to-create feature depends on this holding for every
  // minute of the day, on both faces. Sweep all 1440 and report every minute
  // that fails to round-trip, rather than stopping at the first one.
  it.each(["12h", "24h"] as const)("holds for all 1440 minutes on the %s face", (clock) => {
    const offenders: string[] = [];
    for (let m = 0; m < MINUTES_PER_DAY; m++) {
      const p = polar(DIAL.TRACK, angleAt(m, clock));
      const back = minutesAtPoint(p.x, p.y, clock);
      const diff = Math.min(Math.abs(back - m), MINUTES_PER_DAY - Math.abs(back - m));
      if (diff > 1e-6) offenders.push(`minute ${m} -> ${back}`);
    }
    expect(offenders.slice(0, 5), `${offenders.length} offending minute(s)`).toEqual([]);
  });
});

describe("wrapDelta", () => {
  it("takes the short way round, across midnight in either direction", () => {
    expect(wrapDelta(1430, 10)).toBe(20);
    expect(wrapDelta(10, 1430)).toBe(-20);
    expect(wrapDelta(600, 900)).toBe(300);
    // Exactly half a day is read as clockwise, so a sweep never stalls there.
    expect(wrapDelta(0, 720)).toBe(720);
  });

  it("sums hops into a sweep past a full revolution", () => {
    let at = 0;
    let sweep = 0;
    for (const next of [300, 600, 900, 1200, 60, 360]) {
      sweep += wrapDelta(at, next);
      at = next;
    }
    expect(sweep).toBe(MINUTES_PER_DAY + 360);
  });
});

describe("the two faces differ only by origin", () => {
  it("puts noon at the top of the 12h face", () => {
    const top = polar(DIAL.TRACK, 0);
    expect(minutesAtPoint(top.x, top.y, "12h")).toBe(720);
  });

  it("puts midnight at the top of the 24h face", () => {
    const top = polar(DIAL.TRACK, 0);
    expect(minutesAtPoint(top.x, top.y, "24h")).toBe(0);
  });
});

describe("an event's arc length is clock-independent", () => {
  it.each([
    { name: "a mid-morning span", from: 100, to: 300 },
    { name: "a span crossing the 12h origin (noon)", from: 600, to: 800 },
    { name: "a span crossing the 24h origin (midnight)", from: 1400, to: 30 + MINUTES_PER_DAY },
  ])("$name has the same angular length on both faces", ({ from, to }) => {
    const span12 = angleAt(to, "12h") - angleAt(from, "12h");
    const span24 = angleAt(to, "24h") - angleAt(from, "24h");
    expect.soft(span12).toBeCloseTo(span24, 9);
  });
});

/* --------------------------------- arcPath ---------------------------------- */

describe("arcPath", () => {
  it("draws a full turn as two arc segments, not one degenerate arc", () => {
    const path = arcPath(DIAL.TRACK, 0, 360);
    expect(path.match(/A /g)).toHaveLength(2);
  });

  it("draws an ordinary arc as a single segment", () => {
    const path = arcPath(DIAL.TRACK, 0, 100);
    expect(path.match(/A /g)).toHaveLength(1);
  });

  it("flips the large-arc-flag above 180 degrees of sweep", () => {
    // `A rx ry x-rotation large-arc-flag sweep-flag x y`
    const under = arcPath(DIAL.TRACK, 0, 100).match(/A [\d.]+ [\d.]+ 0 (\d) 1/);
    const over = arcPath(DIAL.TRACK, 0, 200).match(/A [\d.]+ [\d.]+ 0 (\d) 1/);
    expect.soft(under?.[1]).toBe("0");
    expect.soft(over?.[1]).toBe("1");
  });

  it("flips exactly at the 180 degree boundary", () => {
    const at180 = arcPath(DIAL.TRACK, 0, 180).match(/A [\d.]+ [\d.]+ 0 (\d) 1/);
    expect(at180?.[1]).toBe("0");
  });
});

/* ---------------------------------- polar ------------------------------------ */

describe("polar", () => {
  it.each([
    { name: "0 degrees is 12 o'clock (up, negative y)", deg: 0, x: 500, y: 400 },
    { name: "90 degrees is 3 o'clock (right)", deg: 90, x: 600, y: 500 },
    { name: "180 degrees is 6 o'clock (down, positive y)", deg: 180, x: 500, y: 600 },
    { name: "270 degrees is 9 o'clock (left)", deg: 270, x: 400, y: 500 },
  ])("$name", ({ deg, x, y }) => {
    const p = polar(100, deg);
    expect.soft(p.x).toBeCloseTo(x, 9);
    expect.soft(p.y).toBeCloseTo(y, 9);
  });
});

/* ----------------------------- capInset / seamTrim ---------------------------- */

describe("capInset", () => {
  it("shrinks as the radius grows — the overhang is a fixed arc length, not a fixed angle", () => {
    expect(capInset(200)).toBeGreaterThan(capInset(400));
  });
});

describe("seamTrim", () => {
  it("is zero when there is nothing beside the arc (gap = Infinity)", () => {
    expect(seamTrim(DIAL.TRACK, Infinity)).toBe(0);
  });

  it("is positive for two events that abut exactly (gap = 0)", () => {
    expect(seamTrim(DIAL.TRACK, 0)).toBeGreaterThan(0);
  });

  it("floors at zero once the neighbouring gap already exceeds the seam", () => {
    expect(seamTrim(DIAL.TRACK, 1000)).toBe(0);
  });
});

describe("adjacentArcs", () => {
  const span = (start: number, end: number, lane = 0) => ({ start, end, lane });

  it("finds every interior boundary in a chain without changing input order or records", () => {
    const a = span(60, 120);
    const b = span(120, 180);
    const c = span(180, 240);
    const input = [c, a, b];
    const pairs = adjacentArcs(input);
    expect(pairs).toEqual([
      [a, b],
      [b, c],
    ]);
    expect(pairs[0][0]).toBe(a);
    expect(input).toEqual([c, a, b]);
  });

  it.each([0.001, 1, 5])("leaves a real gap of %s untouched", (gap) => {
    expect(adjacentArcs([span(60, 120), span(120 + gap, 180)])).toEqual([]);
  });

  it.each([0.001, 1, 5])("never treats a %s overlap as adjacency", (overlap) => {
    expect(adjacentArcs([span(60, 120), span(120 - overlap, 180)])).toEqual([]);
  });

  it("joins within each lane, never between concentric lanes", () => {
    const a = span(60, 120, 0);
    const b = span(120, 180, 1);
    const c = span(180, 240, 1);
    expect(adjacentArcs([c, a, b])).toEqual([[b, c]]);
  });

  it("ignores deadline pips, including a pip sitting exactly on a join", () => {
    const a = span(60, 120);
    const b = span(120, 180);
    expect(adjacentArcs([a, span(120, 120), b])).toEqual([[a, b]]);
    expect(adjacentArcs([a, span(120, 120)])).toEqual([]);
  });

  it("does not join across a third overlapping arc on the same lane", () => {
    expect(adjacentArcs([span(0, 180), span(60, 120), span(120, 240)])).toEqual([]);
  });

  it("does not wrap a day's last event onto its first", () => {
    expect(adjacentArcs([span(1380, 1440), span(0, 60)])).toEqual([]);
  });

  it("accepts short events and empty agendas without a duration threshold", () => {
    const a = span(60, 61);
    const b = span(61, 62);
    expect(adjacentArcs([a, b])).toEqual([[a, b]]);
    expect(adjacentArcs([])).toEqual([]);
  });
});

describe("joinedArcPath", () => {
  const commands = (d: string) =>
    [...d.matchAll(/A ([\d.e+-]+) ([\d.e+-]+) ([\d.e+-]+) (\d) (\d) ([\d.e+-]+) ([\d.e+-]+)/g)].map(
      (m) => ({
        rx: Number(m[1]),
        ry: Number(m[2]),
        rotation: Number(m[3]),
        x: Number(m[6]),
        y: Number(m[7]),
      }),
    );

  it.each([
    [false, true, 3],
    [true, false, 3],
    [true, true, 2],
  ] as const)("caps only exterior ends (before %s, after %s)", (before, after, count) => {
    const d = joinedArcPath(DIAL.LANE, 30, 60, before, after);
    expect(commands(d)).toHaveLength(count);
    expect(d.match(/L /g)).toHaveLength(Number(before) + Number(after));
    expect(d.endsWith("Z")).toBe(true);
  });

  it.each(["12h", "24h"] as const)(
    "places flat boundaries on exact event minutes in %s",
    (clock) => {
      const from = angleAt(600, clock);
      const to = angleAt(660, clock);
      const d = joinedArcPath(DIAL.LANE, from, to, true, true);
      const parts = commands(d);
      const outerEnd = polar(DIAL.LANE + DIAL.ARC_WIDTH / 2, to);
      const innerStart = polar(DIAL.LANE - DIAL.ARC_WIDTH / 2, from);
      expect(parts[0].x).toBeCloseTo(outerEnd.x, 9);
      expect(parts[0].y).toBeCloseTo(outerEnd.y, 9);
      expect(parts[1].x).toBeCloseTo(innerStart.x, 9);
      expect(parts[1].y).toBeCloseTo(innerStart.y, 9);
    },
  );

  it("traces hollow edges inside the filled footprint", () => {
    const parts = commands(joinedArcPath(DIAL.LANE, 30, 60, true, true, DIAL.ARC_WIDTH, true));
    expect(parts[0].rx).toBe(DIAL.LANE + (DIAL.ARC_WIDTH - ARC_HAIRLINE) / 2);
    expect(parts[1].rx).toBe(DIAL.LANE - (DIAL.ARC_WIDTH - ARC_HAIRLINE) / 2);
  });

  it.each([0, 1, 3])("keeps the shared minute fixed while lane %s widens on hover", (lane) => {
    const r = DIAL.LANE - lane * DIAL.LANE_STEP;
    const width = DIAL.ARC_WIDTH + 3;
    const parts = commands(joinedArcPath(r, 30, 60, true, true, width));
    const expected = polar(r + width / 2, 60);
    expect(parts[0].rx).toBe(r + width / 2);
    expect(parts[1].rx).toBe(r - width / 2);
    expect(parts[0].x).toBeCloseTo(expected.x, 9);
    expect(parts[0].y).toBeCloseTo(expected.y, 9);
  });

  it.each([false, true])(
    "keeps short exterior caps finite and inside their own span (hollow %s)",
    (outline) => {
      for (const [before, after] of [
        [true, false],
        [false, true],
        [true, true],
      ]) {
        const d = joinedArcPath(DIAL.LANE, 0, 0.25, before, after, DIAL.ARC_WIDTH, outline);
        expect(d).not.toMatch(/NaN|Infinity/);
        const parts = commands(d);
        for (const part of parts) {
          expect(part.rx).toBeGreaterThanOrEqual(0);
          expect(part.ry).toBeGreaterThanOrEqual(0);
          if (part.rx < DIAL.ARC_WIDTH) {
            expect(part.ry).toBeLessThanOrEqual((0.25 * Math.PI * DIAL.LANE) / 180);
          }
        }
        const outer = parts[0];
        const inner = parts[parts.length - (before ? 1 : 2)];
        const outerAngle = Math.atan2(outer.x - DIAL.C, DIAL.C - outer.y);
        const innerAngle = Math.atan2(inner.x - DIAL.C, DIAL.C - inner.y);
        expect(outerAngle).toBeGreaterThanOrEqual(innerAngle - 1e-12);
      }
    },
  );

  it("keeps a full turn closed, and draws nothing for a zero-width pip", () => {
    expect(commands(joinedArcPath(DIAL.LANE, 0, 360, true, true))).toHaveLength(4);
    expect(joinedArcPath(DIAL.LANE, 30, 30, true, true)).toBe("");
  });
});

/* -------------------------------- hollowPath --------------------------------- */

/** The arc commands of a path — `A rx ry 0 large-arc sweep x y` — as numbers.
 *  Radius and direction are the whole of what a hollow arc claims. */
function arcs(d: string) {
  return [...d.matchAll(/A ([\d.]+) ([\d.]+) 0 (\d) (\d) (-?[\d.]+) (-?[\d.]+)/g)].map((m) => ({
    r: Number(m[1]),
    sweep: m[4],
    x: Number(m[5]),
    y: Number(m[6]),
  }));
}

const HALF = DIAL.ARC_WIDTH / 2;
/** Where the hairline's own centre line runs: half its weight inside the
 *  silhouette it traces, at each of the four boundaries. */
const OFF = HALF - ARC_HAIRLINE / 2;

describe("hollowPath outlines the arc it replaces", () => {
  const R = DIAL.LANE;
  const d = hollowPath(R, 30, 90);
  const parts = arcs(d);

  // Two edges and two caps, in that order: out along the far edge, round the
  // tail, back along the near one, round the head.
  it("is four arcs: two edges and two caps", () => {
    expect(parts).toHaveLength(4);
  });

  // The claim the whole encoding rests on — the outline occupies exactly the
  // filled stroke's footprint, so switching an event to free moves nothing.
  // Stroked at `ARC_HAIRLINE`, each edge's outside face lands on the filled
  // arc's own.
  it("paints the same band a filled arc of ARC_WIDTH does", () => {
    expect.soft(parts[0].r + ARC_HAIRLINE / 2).toBeCloseTo(R + HALF, 9);
    expect.soft(parts[2].r - ARC_HAIRLINE / 2).toBeCloseTo(R - HALF, 9);
  });

  // Same again at the ends: a cap of half the band, plus half the hairline,
  // reaches exactly as far past the tip as a round cap does — which is what
  // `capInset` shortened the sweep by, so painted length is still duration.
  it("caps the ends at the same reach a round cap has", () => {
    expect.soft(parts[1].r).toBeCloseTo(OFF, 9);
    expect.soft(parts[3].r).toBeCloseTo(OFF, 9);
    expect.soft(parts[1].r + ARC_HAIRLINE / 2).toBeCloseTo(HALF, 9);
  });

  it("centres each cap on the instant its tip stands for", () => {
    const tail = polar(R, 90);
    const gap = Math.hypot(parts[1].x - tail.x, parts[1].y - tail.y);
    expect(gap).toBeCloseTo(OFF, 9);
  });

  // Out clockwise, back anticlockwise: the same path traced one way round
  // would cross itself and the fill would be a bow tie.
  it("traces the far edge forwards and the near edge back", () => {
    expect.soft(parts[0].sweep).toBe("1");
    expect.soft(parts[2].sweep).toBe("0");
  });
});

describe("hollowPath's two degenerate turns", () => {
  const R = DIAL.LANE;

  // The same rule `arcPath` and `EventArc` already keep: once the ends meet
  // there is nothing to cap, and a circle with a notch at midnight reads as a
  // rendering fault rather than as an event.
  it("draws a full turn as two closed rings and no cap at all", () => {
    const parts = arcs(hollowPath(R, 0, 360));
    // Two half-turns per ring, because a single arc whose ends coincide draws
    // nothing — `arcPath`'s own branch, inherited.
    expect.soft(parts).toHaveLength(4);
    const radii = [...new Set(parts.map((p) => Math.round(p.r * 1e6) / 1e6))].sort();
    expect.soft(radii).toEqual([R - OFF, R + OFF]);
    expect.soft(radii).not.toContain(OFF);
  });

  // A sub-cap event collapses to its own round cap, so the hollow of that dot
  // is a ring: the two caps alone, back to back.
  it("hollows a dot into a ring centred on its minute", () => {
    const parts = arcs(hollowPath(R, 45, 45));
    const caps = parts.filter((p) => Math.abs(p.r - OFF) < 1e-9);
    expect.soft(caps).toHaveLength(2);
    const centre = polar(R, 45);
    for (const cap of caps) {
      expect.soft(Math.hypot(cap.x - centre.x, cap.y - centre.y)).toBeCloseTo(OFF, 9);
    }
    // Diametrically opposite each other, which is what makes the pair a circle
    // rather than two arcs of one.
    expect.soft(Math.hypot(caps[0].x - caps[1].x, caps[0].y - caps[1].y)).toBeCloseTo(2 * OFF, 9);
  });
});

describe("travelDots fits whole dots to the run-up's outline", () => {
  const R = DIAL.LANE;
  /** Minutes of run-up, as degrees on the face. */
  const sweep = (minutes: number) => (minutes * 360) / 1440;
  /** The racetrack `hollowPath` traces: two edges, whose lengths sum to twice
   *  the centre line's, plus two caps that together make one circle. */
  const outline = (minutes: number) => {
    const off = (DIAL.ARC_WIDTH - ARC_HAIRLINE) / 2;
    return 2 * ((sweep(minutes) * Math.PI) / 180) * R + 2 * Math.PI * off;
  };
  const pattern = (minutes: number) => {
    const [ink, gap] = travelDots(R, sweep(minutes)).split(" ").map(Number);
    return { ink, pitch: ink + gap };
  };

  // The claim the fitting exists for: the outline is a closed loop, so a
  // pattern that does not divide into its length leaves a pinch where it
  // wraps — two dots crowded together at whichever end of the run-up the
  // arithmetic drops the remainder.
  it.each([5, 10, 15, 20, 25, 30, 45, 60, 90, 120])(
    "a %i-minute run-up closes on a whole number of dots",
    (minutes) => {
      const { pitch } = pattern(minutes);
      const dots = outline(minutes) / pitch;
      expect.soft(dots).toBeCloseTo(Math.round(dots), 6);
      expect.soft(Math.round(dots)).toBeGreaterThanOrEqual(3);
    },
  );

  // A dot is the stroke's own width, not a length of line: the ink is there
  // only because a genuinely zero-length dash is a case renderers disagree
  // about, and it must stay far below the hairline it is capped with.
  it("paints dots rather than dashes", () => {
    expect.soft(pattern(25).ink).toBeLessThan(ARC_HAIRLINE / 10);
  });

  // The pitch is a fact about how dotted the line looks, so it may not drift
  // with duration — fitting adjusts it by less than half a dot either way.
  it("keeps the pitch near its ideal at every duration", () => {
    for (const minutes of [8, 25, 70, 150]) {
      expect.soft(pattern(minutes).pitch).toBeGreaterThan(3);
      expect.soft(pattern(minutes).pitch).toBeLessThan(6);
    }
  });
});

/* --------------------------------- arcLabel ---------------------------------- */

/** The glyph budget the label maths gives an arc, from the outside in. */
function budget(r: number, sweepDeg: number): number {
  const label = arcLabel(r, 0, sweepDeg, "x".repeat(80));
  return label ? label.text.length : 0;
}

describe("arcLabel decides by glyphs, not by minutes", () => {
  // The whole reason the gate is not a duration: the same hour is a different
  // amount of paint on every lane, so a minute threshold would label an event
  // at the rim and crop the same event two lanes in.
  it("gives the same duration a smaller budget on an inner lane", () => {
    const hour = angleAt(60) - angleAt(0);
    const outer = budget(DIAL.LANE, hour);
    const inner = budget(DIAL.LANE - 4 * DIAL.LANE_STEP, hour);
    expect.soft(outer).toBeGreaterThan(inner);
    expect.soft(inner).toBeGreaterThan(0);
  });

  // Where the gate lands in minutes is a consequence, not a setting: half an
  // hour is five glyphs at the rim and under the floor two lanes in.
  it("labels a half hour on the outer lane and refuses it on an inner one", () => {
    const half = angleAt(30) - angleAt(0);
    expect.soft(arcLabel(DIAL.LANE, 0, half, "Standup")).not.toBeNull();
    expect.soft(arcLabel(DIAL.LANE - 2 * DIAL.LANE_STEP, 0, half, "Standup")).toBeNull();
  });

  it("refuses an arc too short to hold five glyphs", () => {
    // A fifteen-minute arc on the innermost lane: 3.75°, about 12 units of
    // paint.
    const quarter = angleAt(15) - angleAt(0);
    expect(arcLabel(DIAL.LANE - 4 * DIAL.LANE_STEP, 0, quarter, "Standup")).toBeNull();
  });

  it("refuses an untitled event rather than printing an ellipsis", () => {
    expect(arcLabel(DIAL.LANE, 0, 90, "   ")).toBeNull();
  });

  it("keeps a title that fits, whole", () => {
    expect(arcLabel(DIAL.LANE, 0, 90, "Lunch")?.text).toBe("Lunch");
  });

  it("cuts a title to the budget, the ellipsis counted", () => {
    const room = budget(DIAL.LANE, 30);
    const label = arcLabel(DIAL.LANE, 0, 30, "Quarterly planning review");
    expect.soft(label?.text).toHaveLength(room);
    expect.soft(label?.text.endsWith("…")).toBe(true);
  });

  it("scales the budget with the sweep", () => {
    expect(budget(DIAL.LANE, 90)).toBeGreaterThan(budget(DIAL.LANE, 45));
  });

  it("fits inside the stroke it is drawn in", () => {
    // The label's whole claim: 11 units of type inside a 14-unit arc, so it
    // costs no radius and reads the same on every lane.
    expect(ARC_LABEL_SIZE * 0.7).toBeLessThan(DIAL.ARC_WIDTH);
  });

  /**
   * A glyph stands on its baseline, so text set straight on the arc's own
   * radius has all its ink to one side of the centre line: outward on the
   * clockwise path, inward on the flipped one, half of every letter hanging
   * off the stroke. `dominant-baseline` is the CSS answer and WebKit ignores
   * it on a `textPath`, so the label path carries the half-cap itself.
   */
  it("rides a half-cap off the arc, so the ink lands on the centre line", () => {
    const head = (d: string) => {
      const [, x, y] = /^M (-?[\d.]+) (-?[\d.]+)/.exec(d) ?? [];
      return Math.hypot(Number(x) - DIAL.C, Number(y) - DIAL.C);
    };
    const off = ARC_LABEL_SIZE * 0.35;
    // Through the top of the face, where the path runs clockwise and the ink
    // would otherwise sit outside the stroke.
    expect
      .soft(head(arcLabel(DIAL.LANE, -45, 45, "Standup")?.d ?? ""))
      .toBeCloseTo(DIAL.LANE - off, 6);
    // And through the bottom, where the path is reversed and the ink would
    // fall inwards instead.
    expect
      .soft(head(arcLabel(DIAL.LANE, 135, 225, "Standup")?.d ?? ""))
      .toBeCloseTo(DIAL.LANE + off, 6);
  });
});

describe("arcLabel makes room for a mark without costing the name", () => {
  // Two glyphs, the gap included — see ARC_MARK_GLYPHS. Asserted through the
  // public answer rather than the constant, so the trade stays visible.
  const MARK_COST = 2;

  it("takes the mark's glyphs out of the title's budget", () => {
    const plain = arcLabel(DIAL.LANE, 0, 90, "x".repeat(80));
    const marked = arcLabel(DIAL.LANE, 0, 90, "x".repeat(80), "barbell");
    expect.soft(marked?.text).toHaveLength((plain?.text.length ?? 0) - MARK_COST);
    expect.soft(marked?.mark).not.toBeNull();
  });

  // The rule the whole feature turns on: a symbol shared with everything on
  // one calendar is worth less than the last two characters of a name.
  it("drops the mark rather than the name when the arc is tight", () => {
    const half = angleAt(30) - angleAt(0);
    const marked = arcLabel(DIAL.LANE, 0, half, "Standup", "barbell");
    expect.soft(marked).not.toBeNull();
    expect.soft(marked?.mark).toBeNull();
    // And it kept every glyph it would have had with no mark asked for.
    expect.soft(marked?.text).toBe(arcLabel(DIAL.LANE, 0, half, "Standup")?.text);
  });

  it("leaves an unmarked label centred, and pushes a marked one along", () => {
    expect.soft(arcLabel(DIAL.LANE, 0, 90, "Lunch")?.startOffset).toBe(50);
    expect.soft(arcLabel(DIAL.LANE, 0, 90, "Lunch", "🍜")?.startOffset).toBeGreaterThan(50);
  });

  it("puts the mark on the arc's own radius", () => {
    const at = arcLabel(DIAL.LANE, 0, 90, "Lunch", "fork-knife")?.mark;
    expect(at).not.toBeUndefined();
    // The glyph rides inside the stroke exactly as the name does — it costs no
    // radius, which is the whole claim the label already makes for itself.
    expect(Math.hypot((at?.x ?? 0) - DIAL.C, (at?.y ?? 0) - DIAL.C)).toBeCloseTo(DIAL.LANE, 6);
  });

  /**
   * The mark leads the name, and "leads" is a fact about *reading* order, not
   * about the sweep: the label reverses its path through the bottom half so
   * the glyphs stay upright, and the mark has to reverse with it. The top and
   * the bottom are the two places where reading order is horizontal, so at
   * both of them leading means sitting to the left — even though at the top
   * that is the smaller angle and at the bottom it is the larger one.
   */
  it.each([
    { name: "above the horizontal", from: 0, to: 90, mid: 45, upright: true },
    { name: "through the bottom", from: 160, to: 200, mid: 180, upright: false },
  ])("keeps the mark left of the name $name", ({ from, to, mid, upright }) => {
    const at = arcLabel(DIAL.LANE, from, to, "Dinner", "fork-knife")?.mark;
    expect.soft(at?.x).toBeLessThan(polar(DIAL.LANE, mid).x);
    // And it is turned the same way the letters beside it are: radially on the
    // clockwise path, and half a turn over on the one that had to flip.
    expect.soft(Math.abs((at?.rotate ?? 0) - mid) < 90).toBe(upright);
  });

  it("ignores a mark on an arc that gets no label at all", () => {
    const quarter = angleAt(15) - angleAt(0);
    expect(arcLabel(DIAL.LANE - 4 * DIAL.LANE_STEP, 0, quarter, "Standup", "barbell")).toBeNull();
  });
});

describe("arcLabel turns its path through the bottom of the face", () => {
  /** Sweep flag of the first arc command — 1 clockwise, 0 anticlockwise. */
  function direction(d: string): string | undefined {
    return /A [\d.]+ [\d.]+ 0 \d (\d)/.exec(d)?.[1];
  }

  it.each([
    { name: "the top", from: -20, to: 20, flag: "1" },
    { name: "just past three o'clock", from: 95, to: 130, flag: "0" },
    { name: "the bottom", from: 170, to: 190, flag: "0" },
    { name: "just past nine o'clock", from: 275, to: 310, flag: "1" },
  ])("runs clockwise at $name only above the horizontal", ({ from, to, flag }) => {
    const label = arcLabel(DIAL.LANE, from, to, "Meeting");
    expect(direction(label?.d ?? "")).toBe(flag);
  });

  it("starts a reversed path at the arc's far end", () => {
    const forward = arcPath(DIAL.LANE, 170, 190);
    const back = arcPath(DIAL.LANE, 170, 190, true);
    expect.soft(back).not.toBe(forward);
    // Same two endpoints, swapped: a reversed path traces the same arc.
    const ends = (d: string) => /^M ([\d.-]+) ([\d.-]+) A .* ([\d.-]+) ([\d.-]+)$/.exec(d);
    const f = ends(forward);
    const b = ends(back);
    expect.soft(Number(b?.[1])).toBeCloseTo(Number(f?.[3]), 6);
    expect.soft(Number(b?.[2])).toBeCloseTo(Number(f?.[4]), 6);
    expect.soft(Number(b?.[3])).toBeCloseTo(Number(f?.[1]), 6);
    expect.soft(Number(b?.[4])).toBeCloseTo(Number(f?.[2]), 6);
  });

  it("still draws a full turn as two segments when reversed", () => {
    expect(arcPath(DIAL.TRACK, 0, 360, true).match(/A /g)).toHaveLength(2);
  });
});
