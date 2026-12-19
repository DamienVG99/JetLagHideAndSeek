import { describe, expect, it } from "vitest";

import { fetchWeather, formatWeatherValue } from "@/lib/weather";

const json = (body: unknown, ok = true) =>
    Promise.resolve({ ok, status: ok ? 200 : 500, json: async () => body });

describe("fetchWeather", () => {
    it("haalt alle vijf de waarden op", async () => {
        const fetcher = ((url: string) =>
            url.includes("air-quality")
                ? json({ current: { us_aqi: 42.4 } })
                : json({
                      current: {
                          time: "2026-12-19T14:45",
                          temperature_2m: 7.26,
                          relative_humidity_2m: 81,
                          wind_speed_10m: 12.34,
                      },
                      hourly: {
                          time: ["2026-12-19T13:00", "2026-12-19T14:00"],
                          precipitation_probability: [10, 35],
                      },
                  })) as unknown as typeof fetch;
        expect(await fetchWeather(51.5, 5.1, fetcher)).toEqual({
            temperature: 7.3,
            humidity: 81,
            wind: 12.3,
            "rain-chance": 35,
            "air-quality": 42,
        });
    });

    it("laat een soort weg als een van de diensten faalt", async () => {
        const fetcher = ((url: string) =>
            url.includes("air-quality")
                ? json({}, false)
                : json({
                      current: { time: "2026-12-19T14:45", temperature_2m: 3 },
                      hourly: { time: [], precipitation_probability: [] },
                  })) as unknown as typeof fetch;
        expect(await fetchWeather(51.5, 5.1, fetcher)).toEqual({
            temperature: 3,
        });
    });

    it("geeft null als niets lukt", async () => {
        const fetcher = (() => json({}, false)) as unknown as typeof fetch;
        expect(await fetchWeather(51.5, 5.1, fetcher)).toBeNull();
    });
});

describe("formatWeatherValue", () => {
    it("zet de eenheid erachter", () => {
        expect(formatWeatherValue("temperature", 7.3)).toBe("7.3 °C");
        expect(formatWeatherValue("air-quality", 42)).toBe("42");
        expect(formatWeatherValue("wind", undefined)).toBe("—");
    });
});
