import { describe, expect, it } from "vitest";
import { at, calendar, event, ms, plan, task } from "../helpers";
import { DEFAULT_WAKING } from "@/lib/events";
import { schedule, splitSchedule } from "@/lib/plan";
import { plannedMinutes, remainingMinutes } from "@/lib/tasks";

/**
 * The walk is day-keyed — `startOfDay` + `addDays` from `from`, `atMinutes`
 * back to instants — so it re-runs west of UTC across the US spring-forward,
 * where a day is 23 hours long and `n × 1440` reasoning breaks first.
 * `TZ=America/Los_Angeles` via this project's own config.
 */

const cal = calendar();

describe("schedule west of UTC, across spring-forward", () => {
  it("a placement on the short day still lands at its wall-clock minute", () => {
    // 2026-03-08 is the US transition day; today is full, so the task
    // overflows onto it, and 08:00 must mean the wall clock's 08:00.
    const t = task({ title: "Essay", due: "2026-03-13 17:00", estimate: 60 });
    const { placements } = schedule([t], [], [cal], DEFAULT_WAKING, at("2026-03-08 07:00"), 14);
    expect.soft(placements).toHaveLength(1);
    expect.soft(placements[0].plan.start).toBe(ms("2026-03-08 08:00"));
    expect.soft(placements[0].plan.end).toBe(ms("2026-03-08 09:00"));
  });

  it("two tasks filling the short day never overlap across the skipped hour", () => {
    const a = task({ title: "A", due: "2026-03-13 17:00", estimate: 120 });
    const b = task({ title: "B", due: "2026-03-13 17:00", estimate: 120 });
    const { placements } = schedule([a, b], [], [cal], DEFAULT_WAKING, at("2026-03-08 07:00"), 14);
    expect(placements).toHaveLength(2);
    const [p, q] = placements.map((x) => x.plan).sort((x, y) => x.start - y.start);
    expect(q.start).toBeGreaterThanOrEqual(p.end);
  });
});

describe("splitSchedule west of UTC, across DST", () => {
  it("walks local days and fills real minutes across the missing spring hour", () => {
    const t = task({ due: "2026-03-08 04:00", estimate: 120 });
    const { placements, unplaced } = splitSchedule(
      t,
      [t],
      [],
      [cal],
      { from: 60, to: 240 },
      at("2026-03-07 23:00"),
      2,
    );
    expect.soft(unplaced).toEqual([]);
    expect.soft(placements).toHaveLength(1);
    expect.soft(placements[0].plan.start).toBeSameInstantAs("2026-03-08 01:00");
    expect.soft(placements[0].plan.end).toBeSameInstantAs("2026-03-08 04:00");
    expect(plannedMinutes({ plans: placements.map((p) => p.plan) })).toBe(120);
  });

  it("does not overstate spring capacity or leak a partial plan past the deadline", () => {
    const t = task({ due: "2026-03-08 04:00", estimate: 121 });
    expect(
      splitSchedule(t, [t], [], [cal], { from: 60, to: 240 }, at("2026-03-08 00:00"), 1),
    ).toEqual({ placements: [], unplaced: [t] });
  });

  it("subtracts real manual work and never schedules over that block", () => {
    const manual = plan("2026-03-08 01:30", "2026-03-08 03:30");
    const t = task({ due: "2026-03-08 04:00", estimate: 90, plans: [manual] });
    const { placements } = splitSchedule(
      t,
      [t],
      [],
      [cal],
      { from: 90, to: 240 },
      at("2026-03-08 01:30"),
      1,
    );
    expect.soft(remainingMinutes(t)).toBe(30);
    expect.soft(placements).toHaveLength(1);
    expect.soft(placements[0].plan.start).toBeSameInstantAs("2026-03-08 03:30");
    expect.soft(placements[0].plan.end).toBeSameInstantAs("2026-03-08 04:00");
    expect(t.plans).toEqual([manual]);
  });

  it("counts the repeated fall hour as real work without overlapping busy time", () => {
    const t = task({ due: "2026-11-01 03:00", estimate: 90 });
    const meeting = event({ start: "2026-11-01 00:30", end: "2026-11-01 02:00" });
    const { placements, unplaced } = splitSchedule(
      t,
      [t],
      [meeting],
      [cal],
      { from: 0, to: 180 },
      at("2026-11-01 00:00"),
      1,
    );
    expect.soft(unplaced).toEqual([]);
    expect
      .soft(placements.map((p) => p.plan.start))
      .toBeInstants(["2026-11-01 00:00", "2026-11-01 02:00"]);
    expect
      .soft(placements.map((p) => p.plan.end))
      .toBeInstants(["2026-11-01 00:30", "2026-11-01 03:00"]);
    const full = task({ due: "2026-11-01 04:00", estimate: 240 });
    const out = splitSchedule(
      full,
      [full],
      [],
      [cal],
      { from: 0, to: 240 },
      at("2026-11-01 00:00"),
      1,
    );
    expect.soft(out.placements[0].plan.end).toBeSameInstantAs("2026-11-01 03:00");
    expect(plannedMinutes({ plans: out.placements.map((p) => p.plan) })).toBe(240);
  });

  it("respects now in the second repeated hour rather than scheduling into the first", () => {
    const now = new Date(ms("2026-11-01 01:15") + 60 * 60_000);
    const t = task({ due: "2026-11-01 02:00", estimate: 45 });
    const { placements, unplaced } = splitSchedule(t, [t], [], [cal], { from: 0, to: 180 }, now, 1);
    expect.soft(unplaced).toEqual([]);
    expect.soft(placements).toHaveLength(1);
    expect.soft(placements[0].plan.start).toBeSameInstantAs(now);
    expect(placements[0].plan.end).toBeSameInstantAs("2026-11-01 02:00");
  });
});
