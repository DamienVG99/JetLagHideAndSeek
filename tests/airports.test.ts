import { readFile } from "node:fs/promises";

import * as turf from "@turf/turf";
import { afterEach, expect, test, vi } from "vitest";

import { polyGeoJSON } from "@/lib/context";
import { findCommercialAirportsInZone } from "@/maps/api/airports";

afterEach(() => {
    vi.unstubAllGlobals();
    polyGeoJSON.set(null);
});

test("only commercial airports, no military air bases", async () => {
    const airports = await readFile(
        new URL("../public/airports.json", import.meta.url),
        "utf8",
    );
    vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response(airports)),
    );

    // Rough box around the Netherlands
    polyGeoJSON.set(
        turf.featureCollection([turf.bboxPolygon([3.3, 50.75, 7.2, 53.5])]),
    );

    const found = (await findCommercialAirportsInZone())
        .map((a) => a.properties.iata)
        .sort();

    expect(found).toContain("AMS");
    expect(found).toContain("EIN");
    expect(found).toContain("RTM");
    // Military air bases that do have an IATA code
    for (const base of ["GLZ", "UDE", "WOE", "LWR", "DHR"]) {
        expect(found).not.toContain(base);
    }
});
