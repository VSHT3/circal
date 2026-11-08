import { describe, expect, it } from "vitest";
import {
  WEATHER_EXTRAS,
  WEATHER_TTL_MS,
  aqiBand,
  readCachedWeather,
  readWeather,
  readWeatherExtra,
  uvBand,
  weatherKind,
  weatherUrls,
} from "@/lib/weather";
import type { Place } from "@/lib/sun";

/** Berlin, as `placeForZone` hands it over, with more decimals than the
 *  request is allowed to carry. */
const berlin: Place = { lat: 52.5235, lon: 13.4115, label: "Berlin" };

/** One realistic Open-Meteo answer, fields as the request asks for them. */
const forecast = {
  latitude: 52.52,
  longitude: 13.41,
  timezone: "Europe/Berlin",
  current: {
    time: "2026-03-08T12:00",
    temperature_2m: 8.4,
    weather_code: 61,
    uv_index: 2.15,
  },
  daily: {
    time: ["2026-03-08"],
    temperature_2m_max: [11.3],
    temperature_2m_min: [1.9],
  },
};

const air = { current: { time: "2026-03-08T12:00", european_aqi: 37 } };

describe("readWeatherExtra", () => {
  it.each(WEATHER_EXTRAS)("keeps %s", (extra) => {
    expect(readWeatherExtra(extra)).toBe(extra);
  });

  it.each([undefined, null, "UV", "aqi", 1, {}])("reads %j as none", (value) => {
    expect(readWeatherExtra(value)).toBe("none");
  });
});

describe("weatherUrls", () => {
  it("rounds the coordinates to two decimals", () => {
    const { forecast: url } = weatherUrls(berlin, "none");
    const params = new URL(url).searchParams;
    expect(params.get("latitude")).toBe("52.52");
    expect(params.get("longitude")).toBe("13.41");
  });

  it("asks for exactly the fields the reading uses", () => {
    const { forecast: url } = weatherUrls(berlin, "none");
    const parsed = new URL(url);
    expect(parsed.origin + parsed.pathname).toBe("https://api.open-meteo.com/v1/forecast");
    expect(parsed.searchParams.get("current")).toBe("temperature_2m,weather_code,uv_index");
    expect(parsed.searchParams.get("daily")).toBe("temperature_2m_max,temperature_2m_min");
    expect(parsed.searchParams.get("timezone")).toBe("auto");
    expect(parsed.searchParams.get("forecast_days")).toBe("1");
  });

  it.each(["none", "uv"] as const)("asks no second server for %s", (extra) => {
    expect(weatherUrls(berlin, extra).air).toBeNull();
  });

  it("asks the air server only when the corner carries air quality", () => {
    const { air: url } = weatherUrls(berlin, "air");
    expect(url).not.toBeNull();
    const parsed = new URL(url!);
    expect(parsed.origin + parsed.pathname).toBe(
      "https://air-quality-api.open-meteo.com/v1/air-quality",
    );
    expect(parsed.searchParams.get("current")).toBe("european_aqi");
    expect(parsed.searchParams.get("latitude")).toBe("52.52");
  });

  it("keeps a south-western place's signs", () => {
    const lima: Place = { lat: -12.0464, lon: -77.0428, label: "Lima" };
    const params = new URL(weatherUrls(lima, "none").forecast).searchParams;
    expect(params.get("latitude")).toBe("-12.05");
    expect(params.get("longitude")).toBe("-77.04");
  });
});

describe("readWeather", () => {
  it("reads a realistic payload, with the coordinates it was asked for", () => {
    expect(readWeather(forecast, air, 1_772_000_000_000, berlin)).toEqual({
      temp: 8.4,
      high: 11.3,
      low: 1.9,
      code: 61,
      uv: 2.15,
      aqi: 37,
      fetchedAt: 1_772_000_000_000,
      lat: 52.52,
      lon: 13.41,
    });
  });

  it("reads the forecast alone when no air was asked for", () => {
    expect(readWeather(forecast, null, 0, berlin)).toMatchObject({ aqi: null, temp: 8.4 });
  });

  it("keeps the temperature when the night carries no UV index", () => {
    const night = { ...forecast, current: { ...forecast.current, uv_index: null } };
    expect(readWeather(night, null, 0, berlin)).toMatchObject({ uv: null, temp: 8.4 });
  });

  it("ignores an air payload it cannot read rather than refusing the reading", () => {
    expect(readWeather(forecast, { current: { european_aqi: "bad" } }, 0, berlin)).toMatchObject({
      aqi: null,
    });
    expect(readWeather(forecast, "nope", 0, berlin)).toMatchObject({ aqi: null });
  });

  it.each([
    ["nothing", undefined],
    ["a string", "sunny"],
    ["no current", { daily: forecast.daily }],
    [
      "a string temperature",
      { ...forecast, current: { ...forecast.current, temperature_2m: "8" } },
    ],
    ["no code", { ...forecast, current: { temperature_2m: 8.4, uv_index: 1 } }],
    ["no daily block", { current: forecast.current }],
    [
      "an empty daily list",
      { ...forecast, daily: { temperature_2m_max: [], temperature_2m_min: [] } },
    ],
    [
      "a daily object rather than a list",
      { ...forecast, daily: { temperature_2m_max: 11.3, temperature_2m_min: 1.9 } },
    ],
    [
      "an infinite temperature",
      { ...forecast, current: { ...forecast.current, temperature_2m: Infinity } },
    ],
  ])("refuses a payload with %s", (_name, value) => {
    expect(readWeather(value, null, 0, berlin)).toBeNull();
  });

  it("reads an unusable timestamp as never fetched, so the TTL re-asks", () => {
    const reading = readWeather(forecast, null, NaN, berlin);
    expect(reading?.fetchedAt).toBe(0);
    expect(Date.now() - (reading?.fetchedAt ?? 0)).toBeGreaterThan(WEATHER_TTL_MS);
  });
});

describe("readCachedWeather", () => {
  const cached = readWeather(forecast, air, 1_772_000_000_000, berlin)!;

  it("round-trips a reading through JSON", () => {
    expect(readCachedWeather(JSON.parse(JSON.stringify(cached)))).toEqual(cached);
  });

  it("keeps a reading with neither extra", () => {
    expect(readCachedWeather({ ...cached, uv: null, aqi: null })).toMatchObject({
      uv: null,
      aqi: null,
    });
  });

  it.each([
    ["nothing", null],
    ["a list", []],
    ["a missing temperature", { ...cached, temp: undefined }],
    ["a string high", { ...cached, high: "11.3" }],
    ["a NaN code", { ...cached, code: NaN }],
    ["no coordinates", { ...cached, lat: undefined, lon: undefined }],
    ["no timestamp", { ...cached, fetchedAt: "yesterday" }],
  ])("refuses %s", (_name, value) => {
    expect(readCachedWeather(value)).toBeNull();
  });

  it("drops an unreadable extra rather than the whole reading", () => {
    expect(readCachedWeather({ ...cached, uv: "high", aqi: {} })).toMatchObject({
      uv: null,
      aqi: null,
      temp: 8.4,
    });
  });
});

describe("weatherKind", () => {
  it.each([
    [0, "Clear", "clear"],
    [1, "Mainly clear", "partly"],
    [2, "Partly cloudy", "partly"],
    [3, "Overcast", "cloudy"],
    [45, "Fog", "fog"],
    [48, "Rime fog", "fog"],
    [53, "Drizzle", "drizzle"],
    [57, "Freezing drizzle", "drizzle"],
    [63, "Rain", "rain"],
    [67, "Freezing rain", "rain"],
    [73, "Snow", "snow"],
    [77, "Snow grains", "snow"],
    [81, "Rain showers", "rain"],
    [86, "Snow showers", "snow"],
    [95, "Thunderstorm", "storm"],
    [99, "Thunderstorm with hail", "storm"],
  ])("reads code %i as %s", (code, label, icon) => {
    expect(weatherKind(code as number)).toEqual({ label, icon });
  });

  it.each([-1, 4, 42, 100, 999])("draws a cloud for the unknown code %i", (code) => {
    expect(weatherKind(code)).toEqual({ label: "Unknown", icon: "cloudy" });
  });
});

describe("uvBand", () => {
  it.each([
    [0, "Low"],
    [2.9, "Low"],
    [3, "Moderate"],
    [5.9, "Moderate"],
    [6, "High"],
    [7.9, "High"],
    [8, "Very high"],
    [10.9, "Very high"],
    [11, "Extreme"],
    [14, "Extreme"],
  ])("reads %d as %s", (uv, band) => {
    expect(uvBand(uv)).toBe(band);
  });
});

describe("aqiBand", () => {
  it.each([
    [0, "Good"],
    [20, "Good"],
    [20.1, "Fair"],
    [40, "Fair"],
    [41, "Moderate"],
    [60, "Moderate"],
    [61, "Poor"],
    [80, "Poor"],
    [81, "Very poor"],
    [100, "Very poor"],
    [101, "Extremely poor"],
  ])("reads %d as %s", (aqi, band) => {
    expect(aqiBand(aqi)).toBe(band);
  });
});
