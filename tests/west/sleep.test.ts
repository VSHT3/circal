import { describe, expect, it } from "vitest";
import { at, day } from "../helpers";
import { sleepPlan, sleepSpans } from "@/lib/sleep";

/**
 * A night is planned in elapsed minutes and drawn in wall-clock ones, so it
 * re-runs across the US spring-forward, where the night of 7 March 2026 loses
 * the hour from 02:00 to 03:00. `TZ=America/Los_Angeles` via this project's
 * own config.
 */

const rule = { target: 480, routine: 45, wake: 8 * 60 };

describe("sleepPlan west of UTC, across spring-forward", () => {
  const plan = sleepPlan(day("2026-03-07"), [], [], rule);

  it("wakes at eight on the wall clock and goes to bed an hour earlier for it", () => {
    expect(plan?.wake).toBeSameInstantAs("2026-03-08 08:00");
    expect(plan?.bed).toBeSameInstantAs("2026-03-07 23:00");
    expect(plan?.minutes).toBe(480);
  });

  it("draws the short morning to the wake minute on the dial", () => {
    expect(
      sleepSpans(day("2026-03-08"), at("2026-03-12 12:00"), { last: plan, tonight: null }),
    ).toEqual([{ start: 0, end: 480 }]);
  });
});
