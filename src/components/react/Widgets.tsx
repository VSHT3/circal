/* ------------------------------------------------------------------ *
 * The dial's complications: five optional readings around the face.
 *
 * Each is a line of label over a line of caption, in the compact voice the
 * moon already speaks on the rim, and each is placed by the same nine
 * positions the moon, the totals and the daily note share. The arithmetic
 * lives in `lib/widgets.ts` and `lib/weather.ts`; what is here is wording,
 * placement and — for the weather alone — the one request this app makes.
 * ------------------------------------------------------------------ */

import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
  Cloud,
  CloudDrizzle,
  CloudFog,
  CloudLightning,
  CloudRain,
  CloudSnow,
  CloudSun,
  Sun,
} from "lucide-react";
import {
  dayKey,
  formatDuration,
  formatRelativeDay,
  formatTimeShort,
  fromDayKey,
  isSameDay,
} from "@/lib/time";
import { dueSummary, lightLeft, nextCountdown, streakDays } from "@/lib/widgets";
import {
  WEATHER_TTL_MS,
  aqiBand,
  readCachedWeather,
  readWeather,
  uvBand,
  weatherKind,
  weatherUrls,
  type WeatherNow,
} from "@/lib/weather";
import type { Settings } from "@/lib/store";
import { CalendarMark } from "./ui/icons";
import type {
  CountdownWidgetProps,
  DueTasksWidgetProps,
  LightLeftWidgetProps,
  StreakWidgetProps,
  WeatherWidgetProps,
} from "./types";

/**
 * The compact drawing's scale, the moon's own corner number. These sit on
 * the stage rather than on the dial, so they keep one size whatever the
 * window does to the face.
 */
export const WIDGET_U = 1.3;

/**
 * The frame every complication draws in: the moon's compact pair of lines,
 * an optional glyph beside them and an optional big value in front.
 *
 * `pointer-events-none` like the moon — these are readings, not controls, and
 * the ring under them keeps every gesture it has.
 */
function Widget({
  aria,
  icon,
  lead,
  head,
  caption,
  extra,
  u,
}: {
  /** One sentence, for a reader who cannot see the two lines. */
  aria: string;
  icon?: ReactNode;
  lead?: string;
  head: ReactNode;
  caption?: ReactNode;
  extra?: string;
  u: number;
}) {
  return (
    <section
      aria-label={aria}
      title={aria}
      className="pointer-events-none max-w-full shrink-0 text-ink-2"
    >
      <div className="flex items-center" style={{ gap: `${8 * u}px` }}>
        {icon}
        {lead && (
          <span
            className="shrink-0 font-medium text-ink tabular-nums"
            style={{ fontSize: `${20 * u}px`, letterSpacing: "-0.02em", lineHeight: 1 }}
          >
            {lead}
          </span>
        )}
        <div className="flex min-w-0 flex-col" style={{ gap: `${2 * u}px` }}>
          <span
            className="label truncate text-ink-2"
            style={{ fontSize: `${10 * u}px`, letterSpacing: "0.1em", lineHeight: 1.3 }}
          >
            {head}
          </span>
          {caption && (
            <span
              className="caption flex min-w-0 items-center tabular-nums"
              style={{ fontSize: `${9 * u}px`, lineHeight: 1.3, gap: `${4 * u}px` }}
            >
              {caption}
            </span>
          )}
          {extra && (
            <span
              className="caption truncate text-ink-3 tabular-nums"
              style={{ fontSize: `${9 * u}px`, lineHeight: 1.3 }}
            >
              {extra}
            </span>
          )}
        </div>
      </div>
    </section>
  );
}

/** The event's own colour, as the agenda row prints it. */
function Dot({ color, u }: { color: string; u: number }) {
  return (
    <span
      aria-hidden
      className="shrink-0 rounded-full"
      style={{ width: `${5 * u}px`, height: `${5 * u}px`, background: color }}
    />
  );
}

/**
 * The wait, rounded down: a countdown that overstates the time you have is
 * worse than none. Days appear only past one, where `formatDuration`'s hours
 * stop being a number anybody reads.
 */
function waitText(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  const perDay = 60 * 24;
  if (minutes < perDay) return `in ${formatDuration(minutes)}`;
  const days = Math.floor(minutes / perDay);
  const hours = Math.floor((minutes - days * perDay) / 60);
  return hours === 0 ? `in ${days}d` : `in ${days}d ${hours}h`;
}

/** The instant in the clock's own voice, dated only when it is not today. */
function stampOf(at: Date, now: Date, clock: Settings["clock"]): string {
  const time = formatTimeShort(at, clock);
  return isSameDay(at, now) ? time : `${formatRelativeDay(at, now)} ${time}`;
}

export function CountdownWidget({
  events,
  calendars,
  tasks,
  now,
  clock,
  to,
  u,
}: CountdownWidgetProps) {
  const next = nextCountdown(events, calendars, tasks, now, to);
  if (!next) {
    const head = to === "deadline" ? "No deadline" : "Nothing next";
    return <Widget u={u} aria={`Countdown: ${head.toLowerCase()} ahead`} head={head} />;
  }
  const wait = waitText(next.at.getTime() - now.getTime());
  const when = `${next.kind} ${stampOf(next.at, now, clock)}`;
  const title = next.title || "Untitled";
  return (
    <Widget
      u={u}
      aria={`Countdown: “${title}” ${when}, ${wait}`}
      head={wait}
      caption={
        <>
          <Dot color={next.color} u={u} />
          <span className="truncate">{title}</span>
        </>
      }
      extra={when}
    />
  );
}

export function DueTasksWidget({ tasks, now, u }: DueTasksWidgetProps) {
  const { overdue, today, top } = dueSummary(tasks, now);
  const counts: string[] = [];
  if (overdue > 0) counts.push(`${overdue} overdue`);
  if (today > 0) counts.push(`${today} today`);
  const head = counts.length > 0 ? counts.join(" · ") : "Nothing due";
  const title = top ? top.title || "Untitled" : null;
  return (
    <Widget
      u={u}
      aria={`Due: ${head}${title ? `, next “${title}”` : ""}`}
      head={head}
      caption={title && <span className="truncate">{title}</span>}
    />
  );
}

export function StreakWidget({ events, calendars, calendarId, today, u }: StreakWidgetProps) {
  const calendar = calendars.find((candidate) => candidate.id === calendarId);
  // Up to a year of expanded days: worked out once per day and edit, not on
  // the shell's minute tick.
  const todayKey = dayKey(today);
  const days = useMemo(
    () => (calendar ? streakDays(events, calendars, calendarId, fromDayKey(todayKey)) : 0),
    [events, calendars, calendar, calendarId, todayKey],
  );
  if (!calendar) {
    return (
      <Widget
        u={u}
        aria="Streak: no calendar chosen"
        head="Streak"
        caption={<span className="truncate">Pick a calendar in Settings</span>}
      />
    );
  }
  const head = `${days} day${days === 1 ? "" : "s"}`;
  return (
    <Widget
      u={u}
      aria={`Streak: ${head} on ${calendar.name}`}
      head={head}
      caption={
        <>
          {/* A calendar is named here, so the colour is its own. */}
          <CalendarMark icon={calendar.icon} color={calendar.color} size={Math.round(10 * u)} />
          <span className="truncate">{calendar.name}</span>
        </>
      }
    />
  );
}

/** Where the last answer is kept, so a reload shows a reading before the wire does. */
const WEATHER_KEY = "circal.weather";

function cachedWeather(): WeatherNow | null {
  try {
    const raw = localStorage.getItem(WEATHER_KEY);
    return raw ? readCachedWeather(JSON.parse(raw) as unknown) : null;
  } catch {
    return null;
  }
}

/**
 * The one external request circal makes, and it is off until somebody asks
 * for it: the browser talks straight to Open-Meteo, with the place rounded to
 * two decimals and nothing else attached. A failure is the last reading, or
 * no reading — never an error on the face.
 */
export function useWeather(settings: Settings): {
  value: WeatherNow | null;
  state: "loading" | "ready" | "failed";
} {
  const { weather, weatherExtra, place } = settings;
  const [value, setValue] = useState<WeatherNow | null>(cachedWeather);
  const [failed, setFailed] = useState(false);
  const lat = place?.lat ?? null;
  const lon = place?.lon ?? null;

  useEffect(() => {
    if (!weather || lat === null || lon === null) return;
    const point = { lat, lon, label: "" };
    const controller = new AbortController();
    let live = true;
    void (async () => {
      const cached = cachedWeather();
      // Rounded as the request rounds it: a cache answers for a place, not a point.
      const usable =
        cached &&
        Math.abs(cached.lat - lat) < 0.01 &&
        Math.abs(cached.lon - lon) < 0.01 &&
        Date.now() - cached.fetchedAt < WEATHER_TTL_MS &&
        (weatherExtra !== "air" || cached.aqi !== null);
      if (usable) {
        if (live) {
          setValue(cached);
          setFailed(false);
        }
        return;
      }
      try {
        const urls = weatherUrls(point, weatherExtra);
        const [forecast, air] = await Promise.all([
          fetch(urls.forecast, { signal: controller.signal }).then((r) => r.json() as unknown),
          urls.air
            ? fetch(urls.air, { signal: controller.signal }).then((r) => r.json() as unknown)
            : Promise.resolve(null),
        ]);
        const next = readWeather(forecast, air, Date.now(), point);
        if (!live) return;
        if (!next) {
          setFailed(true);
          return;
        }
        setValue(next);
        setFailed(false);
        try {
          localStorage.setItem(WEATHER_KEY, JSON.stringify(next));
        } catch {
          // A full or blocked store costs the cache, never the reading.
        }
      } catch {
        if (live) setFailed(true);
      }
    })();
    return () => {
      live = false;
      controller.abort();
    };
  }, [weather, weatherExtra, lat, lon]);

  return { value, state: failed ? "failed" : value ? "ready" : "loading" };
}

const WEATHER_ICONS = {
  clear: Sun,
  partly: CloudSun,
  cloudy: Cloud,
  fog: CloudFog,
  drizzle: CloudDrizzle,
  rain: CloudRain,
  snow: CloudSnow,
  storm: CloudLightning,
} as const;

export function WeatherWidget({ settings, u }: WeatherWidgetProps) {
  const { value, state } = useWeather(settings);
  const { place, weatherExtra } = settings;
  if (!place) {
    return (
      <Widget
        u={u}
        aria="Weather: no place set"
        head="Weather"
        caption={<span className="truncate">Set a place in Settings</span>}
      />
    );
  }
  // A stale reading beats an error: the sky did not change because the
  // network did.
  if (!value) {
    const head = state === "failed" ? "Weather unavailable" : "Weather";
    const caption = state === "failed" ? place.label : "Loading…";
    return (
      <Widget
        u={u}
        // Named the way a reading names it, so a listener learns which place
        // has no answer rather than only that one is missing.
        aria={state === "failed" ? `Weather in ${place.label}: unavailable` : "Weather: loading"}
        head={head}
        caption={<span className="truncate">{caption}</span>}
      />
    );
  }
  const kind = weatherKind(value.code);
  const Icon = WEATHER_ICONS[kind.icon];
  const temp = `${Math.round(value.temp)}°`;
  const range = `H ${Math.round(value.high)}° · L ${Math.round(value.low)}°`;
  const extra =
    weatherExtra === "uv" && value.uv !== null
      ? `UV ${Math.round(value.uv)} · ${uvBand(value.uv)}`
      : weatherExtra === "air" && value.aqi !== null
        ? `AQI ${Math.round(value.aqi)} · ${aqiBand(value.aqi)}`
        : undefined;
  return (
    <Widget
      u={u}
      aria={`Weather in ${place.label}: ${temp}, ${kind.label}, high ${Math.round(value.high)}°, low ${Math.round(value.low)}°${extra ? `, ${extra}` : ""}`}
      // The glyph follows the reading's own size, as the moon's disc does.
      icon={<Icon size={Math.round(15 * u)} strokeWidth={1.75} className="shrink-0 text-ink-2" />}
      lead={temp}
      head={kind.label}
      caption={<span className="truncate">{range}</span>}
      extra={extra}
    />
  );
}

export function LightLeftWidget({ now, place, clock, u }: LightLeftWidgetProps) {
  if (!place) {
    return (
      <Widget
        u={u}
        aria="Daylight: no place set"
        head="Light"
        caption={<span className="truncate">Set a place in Settings</span>}
      />
    );
  }
  const left = lightLeft(now, place);
  if (left.kind === "polar-day") {
    return <Widget u={u} aria="Daylight: the sun does not set today" head="Midnight sun" />;
  }
  if (left.kind === "polar-night") {
    return <Widget u={u} aria="Daylight: the sun does not rise today" head="Polar night" />;
  }
  if (left.kind === "night") {
    const caption = left.sunrise
      ? `sunrise ${formatTimeShort(left.sunrise, clock)}`
      : "before dawn";
    return (
      <Widget
        u={u}
        aria={`Daylight: dark, ${caption}`}
        head="Dark"
        caption={<span className="truncate">{caption}</span>}
      />
    );
  }
  const head = `${formatDuration(left.minutes)} of light`;
  const caption = `sunset ${formatTimeShort(left.sunset, clock)}`;
  return (
    <Widget
      u={u}
      aria={`Daylight: ${head}, ${caption}`}
      head={head}
      caption={<span className="truncate">{caption}</span>}
    />
  );
}
