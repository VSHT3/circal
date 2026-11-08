/* ------------------------------------------------------------------ *
 * Weather: the one thing in circal that asks somebody else a question.
 *
 * Everything else here is computed from what the user wrote, which is why
 * this module is as small as it is. It builds two URLs, reads two payloads
 * and says what a WMO code means; the fetch, the cache key and the drawing
 * belong to the surface that switched the corner on.
 *
 * Open-Meteo is the provider because it answers without a key and without a
 * cookie: a corner of a calendar must not become a login. Coordinates go out
 * rounded to two decimals — a kilometre is finer than weather is, and the
 * whole point of rounding is that the request does not carry a doorstep.
 * ------------------------------------------------------------------ */

import type { Place } from "./sun";
import { isRecord } from "./utils";

/**
 * How long a reading stands before it is asked for again. Half an hour is
 * what the forecast itself moves on, and it keeps a tab left open overnight
 * at under fifty requests.
 */
export const WEATHER_TTL_MS = 30 * 60_000;

/** The second number the corner may carry beside the temperature. Owned
 *  here because this module is the one that reads it; `store.ts` re-exports
 *  it so the settings vocabulary stays one import. */
export const WEATHER_EXTRAS = ["none", "uv", "air"] as const;
export type WeatherExtra = (typeof WEATHER_EXTRAS)[number];

export function readWeatherExtra(value: unknown): WeatherExtra {
  return WEATHER_EXTRAS.includes(value as WeatherExtra) ? (value as WeatherExtra) : "none";
}

const FORECAST_HOST = "https://api.open-meteo.com/v1/forecast";
const AIR_HOST = "https://air-quality-api.open-meteo.com/v1/air-quality";

/** Two decimals: ~1km, finer than any forecast grid, and coarse enough that
 *  the request names a town rather than a street. */
function rounded(degrees: number): number {
  return Math.round(degrees * 100) / 100;
}

/**
 * The requests one reading takes. The air one exists only for `air`: a
 * number nobody asked for is a second server told where they are.
 */
export function weatherUrls(
  place: Place,
  extra: WeatherExtra,
): { forecast: string; air: string | null } {
  const lat = String(rounded(place.lat));
  const lon = String(rounded(place.lon));
  const forecast = new URLSearchParams({
    latitude: lat,
    longitude: lon,
    current: "temperature_2m,weather_code,uv_index",
    daily: "temperature_2m_max,temperature_2m_min",
    timezone: "auto",
    forecast_days: "1",
  });
  const air = new URLSearchParams({
    latitude: lat,
    longitude: lon,
    current: "european_aqi",
    timezone: "auto",
    forecast_days: "1",
  });
  return {
    forecast: `${FORECAST_HOST}?${forecast}`,
    air: extra === "air" ? `${AIR_HOST}?${air}` : null,
  };
}

/** One reading, as the corner draws it and as the cache stores it.
 *  Temperatures are degrees Celsius, which is what the request asks for. */
export interface WeatherNow {
  temp: number;
  high: number;
  low: number;
  /** WMO weather interpretation code; `weatherKind` is what reads it. */
  code: number;
  uv: number | null;
  aqi: number | null;
  fetchedAt: number;
  /** The rounded coordinates this reading was asked for, so a reading cached
   *  in one city is not drawn in another. */
  lat: number;
  lon: number;
}

function finite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** The first number of one of the `daily` arrays, which carry one day. */
function firstOf(daily: unknown, key: string): number | null {
  if (!isRecord(daily)) return null;
  const list = daily[key];
  return Array.isArray(list) ? finite(list[0]) : null;
}

/**
 * The one validator for a reading, whichever server it came from. Anything
 * missing a temperature or a code is refused whole rather than drawn with a
 * hole in it: a corner reading `—°` beside a sun is worse than a corner that
 * says it has nothing.
 */
export function readWeather(
  forecast: unknown,
  air: unknown,
  fetchedAt: number,
  place: Place,
): WeatherNow | null {
  if (!isRecord(forecast)) return null;
  const current = forecast.current;
  if (!isRecord(current)) return null;
  const temp = finite(current.temperature_2m);
  const code = finite(current.weather_code);
  if (temp === null || code === null) return null;
  const high = firstOf(forecast.daily, "temperature_2m_max");
  const low = firstOf(forecast.daily, "temperature_2m_min");
  if (high === null || low === null) return null;
  const airCurrent = isRecord(air) && isRecord(air.current) ? air.current : null;
  return {
    temp,
    high,
    low,
    code,
    // Absent rather than refused: a night request carries no UV index, and a
    // temperature is still the answer the corner was switched on for.
    uv: finite(current.uv_index),
    aqi: airCurrent ? finite(airCurrent.european_aqi) : null,
    fetchedAt: Number.isFinite(fetchedAt) ? fetchedAt : 0,
    lat: rounded(place.lat),
    lon: rounded(place.lon),
  };
}

/** The same reading coming back out of `localStorage`, where anything may
 *  have been hand-edited. Read through one validator, like every other
 *  stored format in this app. */
export function readCachedWeather(value: unknown): WeatherNow | null {
  if (!isRecord(value)) return null;
  const temp = finite(value.temp);
  const high = finite(value.high);
  const low = finite(value.low);
  const code = finite(value.code);
  const fetchedAt = finite(value.fetchedAt);
  const lat = finite(value.lat);
  const lon = finite(value.lon);
  if (temp === null || high === null || low === null || code === null) return null;
  if (fetchedAt === null || lat === null || lon === null) return null;
  return {
    temp,
    high,
    low,
    code,
    uv: finite(value.uv),
    aqi: finite(value.aqi),
    fetchedAt,
    lat,
    lon,
  };
}

/**
 * WMO code 4677 as Open-Meteo sends it, in two words and one of eight
 * drawings. The icon vocabulary is deliberately short: the corner is a line
 * of text with a glyph on it, not a forecast.
 */
export function weatherKind(code: number): {
  label: string;
  icon: "clear" | "partly" | "cloudy" | "fog" | "drizzle" | "rain" | "snow" | "storm";
} {
  switch (code) {
    case 0:
      return { label: "Clear", icon: "clear" };
    case 1:
      return { label: "Mainly clear", icon: "partly" };
    case 2:
      return { label: "Partly cloudy", icon: "partly" };
    case 3:
      return { label: "Overcast", icon: "cloudy" };
    case 45:
      return { label: "Fog", icon: "fog" };
    case 48:
      return { label: "Rime fog", icon: "fog" };
    case 51:
    case 53:
    case 55:
      return { label: "Drizzle", icon: "drizzle" };
    case 56:
    case 57:
      return { label: "Freezing drizzle", icon: "drizzle" };
    case 61:
    case 63:
    case 65:
      return { label: "Rain", icon: "rain" };
    case 66:
    case 67:
      return { label: "Freezing rain", icon: "rain" };
    case 71:
    case 73:
    case 75:
      return { label: "Snow", icon: "snow" };
    case 77:
      return { label: "Snow grains", icon: "snow" };
    case 80:
    case 81:
    case 82:
      return { label: "Rain showers", icon: "rain" };
    case 85:
    case 86:
      return { label: "Snow showers", icon: "snow" };
    case 95:
      return { label: "Thunderstorm", icon: "storm" };
    case 96:
    case 99:
      return { label: "Thunderstorm with hail", icon: "storm" };
    default:
      // A code nothing here names is still a sky: the temperature draws, and
      // the glyph says cloud rather than inventing a forecast.
      return { label: "Unknown", icon: "cloudy" };
  }
}

/** The WHO's five bands, which are what a UV number is for. */
export function uvBand(uv: number): string {
  if (uv < 3) return "Low";
  if (uv < 6) return "Moderate";
  if (uv < 8) return "High";
  if (uv < 11) return "Very high";
  return "Extreme";
}

/** The European AQI's own six bands, by its own breakpoints. */
export function aqiBand(aqi: number): string {
  if (aqi <= 20) return "Good";
  if (aqi <= 40) return "Fair";
  if (aqi <= 60) return "Moderate";
  if (aqi <= 80) return "Poor";
  if (aqi <= 100) return "Very poor";
  return "Extremely poor";
}
