import { describe, expect, it } from "vitest";
import { at, calendar, event, ms, task } from "./helpers";
import { dueSummary, lightLeft, nextCountdown, readCountdownTo, streakDays } from "@/lib/widgets";
import type { Place } from "@/lib/sun";

const work = calendar({ id: "cal-work", name: "Work", color: "#a3d9e4" });
const home = calendar({ id: "cal-home", name: "Home", color: "#c9b6e4" });
const hidden = calendar({ id: "cal-hidden", name: "Hidden", visible: false });

describe("readCountdownTo", () => {
  it.each(["event", "deadline"] as const)("keeps %s", (value) => {
    expect(readCountdownTo(value)).toBe(value);
  });

  it.each([undefined, null, "Event", "task", 1, {}])("reads %j as the next event", (value) => {
    expect(readCountdownTo(value)).toBe("event");
  });
});

describe("nextCountdown, counting to the next event", () => {
  const now = at("2026-03-08 09:00");

  it("takes the soonest occurrence still to start, with its calendar's colour", () => {
    const events = [
      event({ title: "Standup", calendarId: "cal-home", start: "2026-03-08 10:00" }),
      event({ title: "Review", start: "2026-03-08 14:00" }),
    ];
    expect(nextCountdown(events, [work, home], [], now, "event")).toEqual({
      title: "Standup",
      at: at("2026-03-08 10:00"),
      color: "#c9b6e4",
      kind: "starts",
    });
  });

  it("counts to the end of what is running when that comes first", () => {
    const events = [
      event({ title: "Workshop", start: "2026-03-08 08:30", end: "2026-03-08 09:30" }),
      event({ title: "Review", start: "2026-03-08 10:00" }),
    ];
    expect(nextCountdown(events, [work], [], now, "event")).toMatchObject({
      title: "Workshop",
      at: at("2026-03-08 09:30"),
      kind: "ends",
    });
  });

  it("counts to the next start when what is running outlasts it", () => {
    const events = [
      event({ title: "Workshop", start: "2026-03-08 08:00", end: "2026-03-08 11:00" }),
      event({ title: "Review", start: "2026-03-08 10:00" }),
    ];
    expect(nextCountdown(events, [work], [], now, "event")).toMatchObject({
      title: "Review",
      at: at("2026-03-08 10:00"),
      kind: "starts",
    });
  });

  it("counts to the end of what is running when nothing follows it", () => {
    const events = [
      event({ title: "Workshop", start: "2026-03-08 08:00", end: "2026-03-08 17:00" }),
    ];
    expect(nextCountdown(events, [work], [], now, "event")).toMatchObject({
      at: at("2026-03-08 17:00"),
      kind: "ends",
    });
  });

  it("ignores all-day occurrences, which have no minute to count to", () => {
    const events = [
      event({ title: "Holiday", start: "2026-03-08 00:00", end: "2026-03-09 00:00", allDay: true }),
      event({ title: "Call", start: "2026-03-09 11:00" }),
    ];
    expect(nextCountdown(events, [work], [], now, "event")).toMatchObject({
      title: "Call",
      kind: "starts",
    });
  });

  it("ignores a hidden calendar", () => {
    const events = [
      event({ title: "Secret", calendarId: "cal-hidden", start: "2026-03-08 10:00" }),
      event({ title: "Review", start: "2026-03-08 11:00" }),
    ];
    expect(nextCountdown(events, [work, hidden], [], now, "event")).toMatchObject({
      title: "Review",
    });
  });

  it("reaches a recurring occurrence days out", () => {
    const events = [event({ title: "Gym", start: "2026-03-01 07:00", repeat: "daily" })];
    expect(nextCountdown(events, [work], [], now, "event")).toMatchObject({
      title: "Gym",
      at: at("2026-03-09 07:00"),
      kind: "starts",
    });
  });

  it("gives up past a month rather than naming a date as a countdown", () => {
    const events = [event({ title: "Conference", start: "2026-04-20 09:00" })];
    expect(nextCountdown(events, [work], [], now, "event")).toBeNull();
    expect(
      nextCountdown([event({ start: "2026-04-06 09:00" })], [work], [], now, "event"),
    ).toMatchObject({ kind: "starts" });
  });

  it("is null on an empty day", () => {
    expect(nextCountdown([], [work], [], now, "event")).toBeNull();
  });
});

describe("nextCountdown, counting to the next deadline", () => {
  const now = at("2026-03-08 09:00");

  it("takes the soonest open deadline, coloured by its calendar", () => {
    const tasks = [
      task({ title: "Essay", calendarId: "cal-home", due: "2026-03-08 18:00" }),
      task({ title: "Taxes", due: "2026-03-10 12:00" }),
    ];
    expect(nextCountdown([], [work, home], tasks, now, "deadline")).toEqual({
      title: "Essay",
      at: at("2026-03-08 18:00"),
      color: "#c9b6e4",
      kind: "due",
    });
  });

  it("ignores done tasks and deadlines already passed", () => {
    const tasks = [
      task({ title: "Done", due: "2026-03-08 10:00", done: true }),
      task({ title: "Missed", due: "2026-03-08 08:00" }),
      task({ title: "Next", due: "2026-03-09 09:00" }),
    ];
    expect(nextCountdown([], [work], tasks, now, "deadline")).toMatchObject({ title: "Next" });
  });

  it("ignores a hidden calendar and the events beside it", () => {
    const tasks = [
      task({ title: "Secret", calendarId: "cal-hidden", due: "2026-03-08 10:00" }),
      task({ title: "Essay", due: "2026-03-08 18:00" }),
    ];
    const events = [event({ title: "Standup", start: "2026-03-08 09:30" })];
    expect(nextCountdown(events, [work, hidden], tasks, now, "deadline")).toMatchObject({
      title: "Essay",
      kind: "due",
    });
  });

  it("is null when nothing is owed", () => {
    expect(nextCountdown([], [work], [], now, "deadline")).toBeNull();
  });
});

describe("dueSummary", () => {
  const now = at("2026-03-08 12:00");

  it("splits overdue from what is still due today", () => {
    const tasks = [
      task({ title: "Missed", due: "2026-03-08 09:00" }),
      task({ title: "Yesterday", due: "2026-03-07", dueAllDay: true }),
      task({ title: "Tonight", due: "2026-03-08 18:00" }),
      task({ title: "Today", due: "2026-03-08", dueAllDay: true }),
      task({ title: "Tomorrow", due: "2026-03-09 09:00" }),
    ];
    expect(dueSummary(tasks, now)).toMatchObject({ overdue: 2, today: 2 });
  });

  it("counts nothing a task finished", () => {
    const tasks = [
      task({ due: "2026-03-08 09:00", done: true }),
      task({ due: "2026-03-08 18:00", done: true }),
    ];
    expect(dueSummary(tasks, now)).toEqual({ overdue: 0, today: 0, top: null });
  });

  it("tops the list with the most urgent open task, priority breaking a tie", () => {
    const tasks = [
      task({ title: "Later", due: "2026-03-20 09:00" }),
      task({ title: "Normal", due: "2026-03-09 09:00" }),
      task({ title: "Urgent", due: "2026-03-09 09:00", priority: 2 }),
    ];
    expect(dueSummary(tasks, now).top?.title).toBe("Urgent");
  });

  it("counts a midnight deadline as today rather than as the day before", () => {
    const tasks = [task({ due: "2026-03-09 00:00" }), task({ due: "2026-03-08 00:00" })];
    expect(dueSummary(tasks, now)).toMatchObject({ overdue: 1, today: 0 });
  });
});

describe("streakDays", () => {
  const calendars = [work, home];

  it("counts consecutive days ending today", () => {
    const events = [
      event({ start: "2026-03-06 07:00" }),
      event({ start: "2026-03-07 07:00" }),
      event({ start: "2026-03-08 07:00" }),
    ];
    expect(streakDays(events, calendars, "cal-work", at("2026-03-08 09:00"))).toBe(3);
  });

  it("counts from yesterday when today has nothing yet", () => {
    const events = [event({ start: "2026-03-06 07:00" }), event({ start: "2026-03-07 07:00" })];
    expect(streakDays(events, calendars, "cal-work", at("2026-03-08 09:00"))).toBe(2);
  });

  it("stops at a gap", () => {
    const events = [
      event({ start: "2026-03-04 07:00" }),
      event({ start: "2026-03-06 07:00" }),
      event({ start: "2026-03-07 07:00" }),
    ];
    expect(streakDays(events, calendars, "cal-work", at("2026-03-07 21:00"))).toBe(2);
  });

  it("is zero when neither today nor yesterday has one", () => {
    const events = [event({ start: "2026-03-05 07:00" })];
    expect(streakDays(events, calendars, "cal-work", at("2026-03-08 09:00"))).toBe(0);
  });

  it("counts a recurring event's own days", () => {
    const events = [event({ start: "2026-03-01 07:00", repeat: "daily" })];
    expect(streakDays(events, calendars, "cal-work", at("2026-03-08 09:00"))).toBe(8);
  });

  it("counts a weekly rule as the one day a week it fires", () => {
    const events = [event({ start: "2026-03-01 07:00", repeat: "weekly" })];
    expect(streakDays(events, calendars, "cal-work", at("2026-03-08 09:00"))).toBe(1);
  });

  it("counts only the named calendar", () => {
    const events = [
      event({ calendarId: "cal-home", start: "2026-03-07 07:00" }),
      event({ calendarId: "cal-home", start: "2026-03-08 07:00" }),
      event({ start: "2026-03-08 07:00" }),
    ];
    expect(streakDays(events, calendars, "cal-work", at("2026-03-08 09:00"))).toBe(1);
  });

  it("counts a calendar the dial is currently hiding", () => {
    const events = [event({ calendarId: "cal-hidden", start: "2026-03-08 07:00" })];
    expect(streakDays(events, [work, hidden], "cal-hidden", at("2026-03-08 09:00"))).toBe(1);
  });

  it("is zero for an id no calendar answers", () => {
    const events = [event({ calendarId: "cal-gone", start: "2026-03-08 07:00" })];
    expect(streakDays(events, calendars, "cal-gone", at("2026-03-08 09:00"))).toBe(0);
    expect(streakDays(events, calendars, "", at("2026-03-08 09:00"))).toBe(0);
  });

  it("stops at a year and a day", () => {
    const events = [event({ start: "2024-01-01 07:00", repeat: "daily" })];
    expect(streakDays(events, calendars, "cal-work", at("2026-03-08 09:00"))).toBe(366);
  });
});

describe("lightLeft", () => {
  // Real coordinates: Berlin, which the lightcycle band already draws, and
  // Tromsø, which is the whole reason the polar answers exist.
  const berlin: Place = { lat: 52.52, lon: 13.4, label: "Berlin" };
  const tromso: Place = { lat: 69.65, lon: 18.96, label: "Tromsø" };

  it("says how much daylight is left, and when it goes", () => {
    const answer = lightLeft(at("2026-03-08 12:00"), berlin);
    expect(answer.kind).toBe("day");
    if (answer.kind !== "day") return;
    expect(answer.minutes).toBeGreaterThan(5 * 60);
    expect(answer.minutes).toBeLessThan(7 * 60);
    expect(answer.sunset.getTime()).toBe(ms("2026-03-08 12:00") + answer.minutes * 60_000);
  });

  it("names this morning's sunrise before it has happened", () => {
    const answer = lightLeft(at("2026-03-08 03:00"), berlin);
    expect(answer.kind).toBe("night");
    if (answer.kind !== "night") return;
    expect(answer.sunrise?.getDate()).toBe(8);
    expect(answer.sunrise!.getTime()).toBeGreaterThan(ms("2026-03-08 03:00"));
  });

  it("names tomorrow's sunrise after dark", () => {
    const answer = lightLeft(at("2026-03-08 23:00"), berlin);
    expect(answer.kind).toBe("night");
    if (answer.kind !== "night") return;
    expect(answer.sunrise?.getDate()).toBe(9);
  });

  it("says polar day rather than a very large number", () => {
    expect(lightLeft(at("2026-06-21 12:00"), tromso)).toEqual({ kind: "polar-day" });
  });

  it("says polar night rather than nothing at all", () => {
    expect(lightLeft(at("2026-12-21 12:00"), tromso)).toEqual({ kind: "polar-night" });
  });
});
