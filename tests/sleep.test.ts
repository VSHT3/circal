import { describe, expect, it } from "vitest";
import { at, calendar, day, event, ms, task } from "./helpers";
import { dayAgenda, type CalEvent } from "@/lib/events";
import {
  SLEEP_ROUTINE_DEFAULT,
  SLEEP_TARGET_DEFAULT,
  readSleepRoutine,
  readSleepTarget,
  sleepNow,
  sleepPlan,
  sleepSpans,
  type SleepPlan,
} from "@/lib/sleep";
import type { Task } from "@/lib/tasks";

const work = calendar({ id: "cal-work" });
/** Eight hours, forty-five minutes to get out, up at eight. */
const rule = { target: 480, routine: 45, wake: 8 * 60 };

/** The night of 10 March 2026, a Tuesday with no clock change near it. */
function night(events: CalEvent[], tasks: Task[] = []): SleepPlan | null {
  const on = (key: string) => dayAgenda(events, [work], day(key), tasks).all;
  return sleepPlan(day("2026-03-10"), on("2026-03-10"), on("2026-03-11"), rule);
}

describe("sleepPlan, the morning", () => {
  it("wakes at the usual time when tomorrow asks for nothing", () => {
    const plan = night([]);
    expect(plan?.wake).toBeSameInstantAs("2026-03-11 08:00");
    expect(plan?.bed).toBeSameInstantAs("2026-03-11 00:00");
    expect(plan).toMatchObject({ minutes: 480, early: false });
  });

  it("wakes earlier for the first event, its travel and the routine", () => {
    const plan = night([event({ start: "2026-03-11 09:00", travel: 30 })]);
    expect(plan?.wake).toBeSameInstantAs("2026-03-11 07:45");
    expect(plan?.bed).toBeSameInstantAs("2026-03-10 23:45");
    expect(plan?.early).toBe(true);
  });

  it("never wakes later than usual for an afternoon", () => {
    const plan = night([event({ start: "2026-03-11 14:00" })]);
    expect(plan?.wake).toBeSameInstantAs("2026-03-11 08:00");
    expect(plan?.early).toBe(false);
  });

  it("takes the earliest of several", () => {
    const plan = night([
      event({ start: "2026-03-11 08:30" }),
      event({ start: "2026-03-11 07:00" }),
    ]);
    expect(plan?.wake).toBeSameInstantAs("2026-03-11 06:15");
  });

  it("ignores what books nothing: all-day, free, and a bare deadline", () => {
    const plan = night(
      [
        event({ start: "2026-03-11 00:00", end: "2026-03-12 00:00", allDay: true }),
        event({ start: "2026-03-11 06:00", free: true }),
      ],
      [task({ due: "2026-03-11 06:00" })],
    );
    expect(plan?.wake).toBeSameInstantAs("2026-03-11 08:00");
  });

  it("counts a task's planned block as a commitment", () => {
    const plan = night(
      [],
      [
        task({
          due: "2026-03-11 18:00",
          plans: [{ start: ms("2026-03-11 06:00"), end: ms("2026-03-11 07:00") }],
        }),
      ],
    );
    expect(plan?.wake).toBeSameInstantAs("2026-03-11 05:15");
  });
});

describe("sleepPlan, the evening", () => {
  it("starts the night when a late event ends, and says how short it is", () => {
    const plan = night([event({ start: "2026-03-10 22:00", end: "2026-03-11 01:30" })]);
    expect(plan?.bed).toBeSameInstantAs("2026-03-11 01:30");
    expect(plan?.wake).toBeSameInstantAs("2026-03-11 08:00");
    expect(plan?.minutes).toBe(390);
  });

  it("reads a start after midnight as keeping you up, not as the morning", () => {
    const plan = night([event({ start: "2026-03-11 00:30", end: "2026-03-11 01:00" })]);
    expect(plan?.bed).toBeSameInstantAs("2026-03-11 01:00");
    expect(plan?.wake).toBeSameInstantAs("2026-03-11 08:00");
  });

  it("follows back-to-back late events to the last one", () => {
    const plan = night([
      event({ start: "2026-03-11 00:30", end: "2026-03-11 02:00" }),
      event({ start: "2026-03-10 23:00", end: "2026-03-11 00:30" }),
    ]);
    expect(plan?.bed).toBeSameInstantAs("2026-03-11 02:00");
  });

  it("leaves an evening event that ends before bedtime alone", () => {
    const plan = night([event({ start: "2026-03-10 20:00", end: "2026-03-10 23:00" })]);
    expect(plan?.bed).toBeSameInstantAs("2026-03-11 00:00");
  });

  it("has no night to offer when something booked runs through it", () => {
    expect(night([event({ start: "2026-03-10 22:00", end: "2026-03-11 09:00" })])).toBeNull();
  });
});

describe("sleepSpans", () => {
  const last: SleepPlan = {
    bed: at("2026-03-10 00:00"),
    wake: at("2026-03-10 08:00"),
    minutes: 480,
    early: false,
  };
  const tonight: SleepPlan = {
    bed: at("2026-03-10 23:45"),
    wake: at("2026-03-11 07:45"),
    minutes: 480,
    early: true,
  };
  const nights = { last, tonight };
  const face = day("2026-03-10");

  it("draws both pieces on a day that is not today", () => {
    expect(sleepSpans(face, at("2026-03-14 12:00"), nights)).toEqual([
      { start: 0, end: 480 },
      { start: 1425, end: 1440 },
    ]);
  });

  it("keeps the morning's piece until you are up", () => {
    expect(sleepSpans(face, at("2026-03-10 07:00"), nights)).toEqual([{ start: 0, end: 480 }]);
  });

  it("draws nothing through the day", () => {
    expect(sleepSpans(face, at("2026-03-10 12:00"), nights)).toEqual([]);
  });

  it("brings tonight's piece in with the evening", () => {
    expect(sleepSpans(face, at("2026-03-10 18:00"), nights)).toEqual([{ start: 1425, end: 1440 }]);
  });

  it("gives a bedtime after midnight to the next day's face", () => {
    const late = { ...tonight, bed: at("2026-03-11 00:30") };
    expect(sleepSpans(face, at("2026-03-14 12:00"), { last: null, tonight: late })).toEqual([]);
    expect(
      sleepSpans(day("2026-03-11"), at("2026-03-14 12:00"), { last: late, tonight: null }),
    ).toEqual([{ start: 30, end: 465 }]);
  });
});

describe("sleepNow", () => {
  const last = { bed: at("2026-03-09 23:00"), wake: at("2026-03-10 07:00"), minutes: 480 };
  const tonight = { bed: at("2026-03-10 23:45"), wake: at("2026-03-11 07:45"), minutes: 480 };
  const nights = {
    last: { ...last, early: false },
    tonight: { ...tonight, early: false },
  };

  it("is last night until its wake time", () => {
    expect(sleepNow(at("2026-03-10 03:00"), nights)).toBe(nights.last);
  });

  it("is nothing during the day", () => {
    expect(sleepNow(at("2026-03-10 12:00"), nights)).toBeNull();
  });

  it("is tonight from the evening", () => {
    expect(sleepNow(at("2026-03-10 19:00"), nights)).toBe(nights.tonight);
  });
});

describe("the stored numbers", () => {
  it.each([
    [480, 480],
    [450.4, 450],
    [10, 240],
    [5000, 720],
    ["480", SLEEP_TARGET_DEFAULT],
    [NaN, SLEEP_TARGET_DEFAULT],
    [undefined, SLEEP_TARGET_DEFAULT],
  ])("reads a target of %j as %i", (value, expected) => {
    expect(readSleepTarget(value)).toBe(expected);
  });

  it.each([
    [0, 0],
    [45, 45],
    [-5, 0],
    [999, 240],
    [null, SLEEP_ROUTINE_DEFAULT],
  ])("reads a routine of %j as %i", (value, expected) => {
    expect(readSleepRoutine(value)).toBe(expected);
  });
});
