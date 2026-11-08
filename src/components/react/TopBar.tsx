/* ------------------------------------------------------------------ *
 * The chrome above the dial: sidebar, step-and-title, view switch,
 * search, new event, settings.
 *
 * Three columns, the view switch centred on the bar. The title sits beside
 * the arrows that change it rather than across the bar from them: the
 * control and what it controls are one group, and it truncates before it
 * collides with anything. Shortcuts live in tooltips; the one chip left is
 * on search, the command that finds every other one.
 * ------------------------------------------------------------------ */

import { ChevronLeft, ChevronRight, Circle, PanelLeft, Plus, Search, Settings } from "lucide-react";
import { addDays, formatDayHeader, formatDayRange, startOfWeek } from "@/lib/time";
import type { TopBarProps } from "@/components/react/types";
import { ActionPill, IconButton, Kbd, MOD, Segmented } from "@/components/react/ui/primitives";

export default function TopBar({
  day,
  view,
  sidebarOpen,
  onStep,
  weekStart,
  actions,
}: TopBarProps) {
  const from = startOfWeek(day, weekStart);
  const to = addDays(from, 6);
  const { weekday, date } = formatDayHeader(day);
  // The year only where the title would otherwise leave it out: a range
  // across New Year already prints both of its own.
  const [title, year] =
    view === "day"
      ? [`${weekday}, ${date}`, day.getFullYear()]
      : view === "week"
        ? [
            formatDayRange(from, to),
            from.getFullYear() === to.getFullYear() ? from.getFullYear() : null,
          ]
        : view === "year"
          ? [`${day.getFullYear()}`, null]
          : ["Life", null];

  return (
    <div className="grid h-12 shrink-0 grid-cols-[minmax(0,1fr)_auto_minmax(max-content,1fr)] items-center gap-3 border-b border-hairline px-3">
      <div className="flex min-w-0 items-center gap-1">
        <IconButton label="Toggle sidebar" active={sidebarOpen} onClick={actions.toggleSidebar}>
          <PanelLeft size={15} strokeWidth={1.75} />
        </IconButton>

        {/* The mark, which is the favicon: identity, not a control, at `ink-2`
            because chrome is grey. The first thing to go on a narrow bar. */}
        <span className="mr-1 ml-1.5 hidden items-center gap-2 text-ink-2 min-[1180px]:flex">
          <Circle size={14} strokeWidth={1.75} aria-hidden="true" />
          <span className="font-mono text-[13px] tracking-[0.14em]">circal</span>
        </span>

        {/* Gone below 480px: the drawer's mini-month, a tap on a week ring and
            ⌘P all pick a day there, and a view or the drawer has no second
            route. */}
        <div className="ml-1 hidden items-center min-[480px]:flex">
          <IconButton label="Previous" onClick={() => onStep(-1)}>
            <ChevronLeft size={15} strokeWidth={1.75} />
          </IconButton>
          <IconButton label="Next" onClick={() => onStep(1)}>
            <ChevronRight size={15} strokeWidth={1.75} />
          </IconButton>
          <ActionPill
            label="Today (T)"
            icon={<span className="text-[13px]">Today</span>}
            onClick={actions.goToday}
          />
        </div>

        <h1 className="ml-2 hidden min-w-0 truncate text-[14px] font-medium text-ink tabular-nums min-[760px]:block">
          {title}
          {year !== null && <span className="ml-1.5 font-normal text-ink-3">{year}</span>}
        </h1>
      </div>

      <Segmented
        value={view}
        onChange={actions.setView}
        options={[
          { id: "day", label: "Day", title: `Day (${MOD}D)` },
          { id: "week", label: "Week", title: `Week (${MOD}E)` },
          { id: "year", label: "Year", title: `Year (${MOD}Y)` },
          { id: "life", label: "Life", title: `Life (${MOD}L)` },
        ]}
      />

      <div className="flex items-center justify-end gap-1">
        <ActionPill
          label={`Search and commands (${MOD}P)`}
          className="min-[900px]:bg-(--veil-05) min-[900px]:pr-1 min-[900px]:pl-2"
          icon={
            <>
              <Search size={14} strokeWidth={1.75} />
              <span className="hidden items-center gap-1.5 min-[900px]:flex">
                <span className="mr-3 text-[13px]">Search</span>
                <Kbd>{MOD}</Kbd>
                <Kbd>P</Kbd>
              </span>
            </>
          }
          onClick={actions.openPalette}
        />
        <IconButton label={`New event (${MOD}N)`} onClick={actions.newEvent}>
          <Plus size={15} strokeWidth={1.75} />
        </IconButton>
        <IconButton label="Settings" onClick={actions.openSettings}>
          <Settings size={15} strokeWidth={1.75} />
        </IconButton>
      </div>
    </div>
  );
}
