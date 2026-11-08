import { describe, expect, it } from "vitest";
import { at, calendar, event, task } from "../helpers";
import { dueSummary, streakDays } from "@/lib/widgets";

/**
 * The streak walks local days with `addDays` and asks `occurrencesOn` about
 * each one, so it re-runs west of UTC across the US spring-forward, where a
 * day is 23 hours long and any `n × 1440` reasoning counts one day short.
 * `TZ=America/Los_Angeles` via this project's own config.
 */

const work = calendar({ id: "cal-work" });

describe("streakDays west of UTC, across spring-forward", () => {
  it("counts the short day as a day", () => {
    // 2026-03-08 is the transition day; 02:00 never happens.
    const events = [event({ start: "2026-03-06 07:00", repeat: "daily" })];
    expect(streakDays(events, [work], "cal-work", at("2026-03-09 09:00"))).toBe(4);
  });

  it("does not skip the hour the clocks took", () => {
    const events = [
      event({ start: "2026-03-07 07:00" }),
      event({ start: "2026-03-08 07:00" }),
      event({ start: "2026-03-09 07:00" }),
    ];
    expect(streakDays(events, [work], "cal-work", at("2026-03-09 23:30"))).toBe(3);
  });

  it("counts back across the repeated fall hour", () => {
    // 2026-11-01 is the fall-back day, 25 hours long.
    const events = [event({ start: "2026-10-30 07:00", repeat: "daily" })];
    expect(streakDays(events, [work], "cal-work", at("2026-11-02 09:00"))).toBe(4);
  });
});

describe("dueSummary west of UTC", () => {
  it("splits at the short day's own midnight", () => {
    const now = at("2026-03-08 12:00");
    const tasks = [
      task({ due: "2026-03-08 01:00" }),
      task({ due: "2026-03-08 23:30" }),
      task({ due: "2026-03-09 00:30" }),
    ];
    expect(dueSummary(tasks, now)).toMatchObject({ overdue: 1, today: 1 });
  });
});
