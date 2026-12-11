import { describe, expect, test } from "vitest";

import { dropOverseasParts } from "@/maps/api/overpass";

const square = (lng: number, lat: number, size: number) => [
    [
        [lng, lat],
        [lng + size, lat],
        [lng + size, lat + size],
        [lng, lat + size],
        [lng, lat],
    ],
];

const multi = (...parts: number[][][][]) => ({
    type: "Feature" as const,
    properties: {},
    geometry: { type: "MultiPolygon" as const, coordinates: parts },
});

describe("dropOverseasParts", () => {
    const mainland = square(3.5, 50.8, 3.5); // ongeveer Nederland
    const wadden = square(5.2, 53.4, 0.2); // eiland vlak voor de kust
    const caribbean = square(-68.4, 12.0, 0.3); // ongeveer Bonaire

    test("drops parts far from the main land, keeps nearby islands", () => {
        const result = dropOverseasParts(multi(mainland, wadden, caribbean));
        expect(result.geometry.coordinates).toEqual([mainland, wadden]);
    });

    test("a territory on its own stays", () => {
        const result = dropOverseasParts(multi(caribbean));
        expect(result.geometry.coordinates).toEqual([caribbean]);
    });

    test("polygons are left alone", () => {
        const feature = {
            type: "Feature" as const,
            properties: {},
            geometry: { type: "Polygon" as const, coordinates: mainland },
        };
        expect(dropOverseasParts(feature)).toBe(feature);
    });
});
