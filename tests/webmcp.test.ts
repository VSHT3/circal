import { describe, expect, it } from "vitest";
import { at, calendar, event, task } from "./helpers";
import type { QuickAdd, QuickTask } from "@/lib/quickadd";
import { webMcpTools, type WebMcpHost } from "@/lib/webmcp";

const NOW = at("2026-03-08 10:07");

/** A host over fixed records; `added` and `ticked` record what the shell was asked to do. */
function host() {
  const added: (QuickAdd | QuickTask)[] = [];
  const ticked: string[] = [];
  const opened: Date[] = [];
  const h: WebMcpHost = {
    read: () => ({
      events: [
        event({
          id: "standup",
          title: "Standup",
          start: "2026-03-08 09:00",
          end: "2026-03-08 09:30",
        }),
        event({
          id: "holiday",
          title: "Holiday",
          calendarId: "feed",
          start: "2026-03-08 12:00",
          end: "2026-03-08 13:00",
        }),
      ],
      calendars: [
        calendar({ id: "cal-work", name: "Work" }),
        calendar({
          id: "feed",
          name: "Holidays",
          feed: { url: "https://x", fetchedAt: 0, error: "" },
        }),
      ],
      tasks: [task({ id: "report", title: "Report", due: "2026-03-08 17:00", estimate: 60 })],
      wakingFrom: 8 * 60,
      wakingTo: 18 * 60,
      defaultDuration: 60,
    }),
    quickAdd: (spec) => added.push(spec),
    toggleTask: (id) => ticked.push(id),
    openDay: (day) => opened.push(day),
    now: () => NOW,
  };
  const tools = new Map(webMcpTools(h).map((tool) => [tool.name, tool]));
  const run = (name: string, input: Record<string, unknown> = {}) =>
    tools.get(name)!.execute(input);
  return { run, added, ticked, opened };
}

describe("list_day", () => {
  it("lists events, a subscription's as read-only, and a task's deadline", () => {
    const { run } = host();
    expect(run("list_day", { date: "2026-03-08" })).toEqual({
      date: "2026-03-08",
      occurrences: [
        expect.objectContaining({
          id: "standup",
          kind: "event",
          start: "2026-03-08T09:00",
          readOnly: false,
        }),
        expect.objectContaining({ id: "holiday", calendar: "Holidays", readOnly: true }),
        expect.objectContaining({
          id: "report",
          kind: "task due",
          start: "2026-03-08T17:00",
          done: false,
        }),
      ],
    });
  });

  it.each(["2026-02-30", "8 March", 20260308])("refuses %o as a day", (date) => {
    expect(host().run("list_day", { date })).toHaveProperty("error");
  });
});

describe("free_slots", () => {
  it("finds the gaps inside the waking window around booked time", () => {
    const { run } = host();
    expect(run("free_slots", { date: "2026-03-08", minutes: 120 })).toEqual({
      date: "2026-03-08",
      gaps: [
        { start: "2026-03-08T09:30", end: "2026-03-08T12:00", minutes: 150 },
        { start: "2026-03-08T13:00", end: "2026-03-08T18:00", minutes: 300 },
      ],
    });
  });

  it("takes a window when one is given", () => {
    expect(
      host().run("free_slots", { date: "2026-03-08", minutes: 30, from: "6", to: "9:00" }),
    ).toEqual({
      date: "2026-03-08",
      gaps: [{ start: "2026-03-08T06:00", end: "2026-03-08T09:00", minutes: 180 }],
    });
  });

  it.each([
    { minutes: 0 },
    { minutes: 1.5 },
    { minutes: 30, from: "18:00", to: "08:00" },
    { minutes: 30, from: "noon" },
  ])("refuses $minutes minutes from $from to $to", (input) => {
    expect(host().run("free_slots", { date: "2026-03-08", ...input })).toHaveProperty("error");
  });
});

describe("search", () => {
  it("ranks events and tasks together and says which field matched", () => {
    const { results } = host().run("search", { query: "rep" }) as { results: unknown[] };
    expect(results).toEqual([
      expect.objectContaining({ id: "report", kind: "task", matched: "title" }),
    ]);
  });
});

describe("quick_add", () => {
  it("hands a parsed task to the shell and says where it lands", () => {
    const { run, added } = host();
    expect(run("quick_add", { text: "invoice due tomorrow 5pm" })).toEqual({
      created: "task",
      title: "invoice",
      due: "2026-03-09T17:00",
    });
    expect(added.map((spec) => spec.kind)).toEqual(["task"]);
  });

  it("measures relative words from the given date", () => {
    expect(host().run("quick_add", { text: "lunch tomorrow 1pm 45m", date: "2026-04-01" })).toEqual(
      {
        created: "event",
        title: "lunch",
        start: "2026-04-02T13:00",
        end: "2026-04-02T13:45",
      },
    );
  });

  it("refuses a bare title and writes nothing", () => {
    const { run, added } = host();
    expect(run("quick_add", { text: "lunch" })).toHaveProperty("error");
    expect(added).toEqual([]);
  });
});

describe("toggle_done", () => {
  it("ticks a task through the shell and reports the new state", () => {
    const { run, ticked } = host();
    expect(run("toggle_done", { id: "report" })).toEqual({ id: "report", done: true });
    expect(ticked).toEqual(["report"]);
  });

  it.each(["standup", "nobody"])("refuses %o, which is no task", (id) => {
    const { run, ticked } = host();
    expect(run("toggle_done", { id })).toHaveProperty("error");
    expect(ticked).toEqual([]);
  });
});
