import * as turf from "@turf/turf";
import { describe, expect, it, vi } from "vitest";

import { fetchWeatherGrid } from "@/lib/weather";
import { inWeatherZone, weatherArea } from "@/maps/questions/weather";

const bbox = [5, 52, 6, 53];
// Het wordt warmer naar het oosten: 10 °C bij 5.0, 20 °C bij 6.0
const grid: [number, number, number][] = [];
for (const lat of [52.1, 52.5, 52.9]) {
    for (const lng of [5.1, 5.4, 5.7, 5.9]) {
        grid.push([lat, lng, 10 + (lng - 5) * 10]);
    }
}
const inside = (area: any, lng: number, lat: number) =>
    turf.booleanPointInPolygon(turf.point([lng, lat]), area);

describe("weerzone", () => {
    it("hoger dan de zoekers: het warme oosten", () => {
        const area = weatherArea(grid, 15, true)!;
        expect(inside(area, 5.9, 52.5)).toBe(true);
        expect(inside(area, 5.1, 52.5)).toBe(false);
    });
    it("lager dan de zoekers: het koele westen", () => {
        const area = weatherArea(grid, 15, false)!;
        expect(inside(area, 5.1, 52.5)).toBe(true);
        expect(inside(area, 5.9, 52.5)).toBe(false);
    });
    it("te weinig punten: geen zone", () => {
        expect(weatherArea(grid.slice(0, 2), 15, true)).toBeNull();
    });
});

describe("zone en verstopper", () => {
    it("een plek in het warme oosten hoort bij hoger", () => {
        expect(inWeatherZone(grid, 15, true, undefined, 52.5, 5.9)).toBe(true);
        expect(inWeatherZone(grid, 15, false, undefined, 52.5, 5.9)).toBe(
            false,
        );
    });
    it("de plek van de zoekers sluit aan op hun eigen meting", () => {
        // Zoekers maten 12 °C op een plek waar het raster 17 zou geven:
        // met die meting als extra punt ligt hun plek op de rand.
        const area = weatherArea(grid, 12, true, [52.5, 5.7])!;
        expect(inside(area, 5.9, 52.5)).toBe(true);
    });
});

describe("momentopname ophalen", () => {
    it("vraagt alle rasterpunten in één keer op", async () => {
        const fetcher = vi.fn(async (url: any) => {
            const lats = String(url)
                .match(/latitude=([^&]+)/)![1]
                .split(",");
            return {
                ok: true,
                json: async () =>
                    lats.map((_, i) => ({ current: { temperature_2m: i } })),
            } as any;
        });
        const result = await fetchWeatherGrid(
            "temperature",
            bbox,
            fetcher as any,
        );
        expect(fetcher).toHaveBeenCalledTimes(1);
        expect(result).toHaveLength(100);
        expect(result![99][2]).toBe(99);
    });
    it("geeft null als de aanvraag mislukt", async () => {
        const fetcher = vi.fn(async () => ({ ok: false, status: 500 }) as any);
        expect(await fetchWeatherGrid("wind", bbox, fetcher as any)).toBeNull();
    });
});
