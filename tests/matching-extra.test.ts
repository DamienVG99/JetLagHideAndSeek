import * as turf from "@turf/turf";
import { describe, expect, it } from "vitest";

import { landmassArea, streetArea } from "@/maps/questions/matching";

describe("zelfde straat of pad", () => {
    it("strook rond alle stukken van de straat", () => {
        const area = streetArea([
            turf.lineString([
                [5.0, 52.0],
                [5.01, 52.0],
            ]),
            turf.lineString([
                [5.01, 52.0],
                [5.01, 52.01],
            ]),
        ]);
        // Op de straat en net ernaast: binnen; een blok verderop: buiten
        expect(turf.booleanPointInPolygon([5.005, 52.0001], area)).toBe(true);
        expect(turf.booleanPointInPolygon([5.0101, 52.005], area)).toBe(true);
        expect(turf.booleanPointInPolygon([5.005, 52.005], area)).toBe(false);
    });
});

describe("zelfde landmassa", () => {
    const island = turf.polygon([
        [
            [5.0, 52.0],
            [5.1, 52.0],
            [5.1, 52.1],
            [5.0, 52.1],
            [5.0, 52.0],
        ],
    ]);
    const islet = turf.polygon([
        [
            [5.02, 52.02],
            [5.03, 52.02],
            [5.03, 52.03],
            [5.02, 52.03],
            [5.02, 52.02],
        ],
    ]);
    const bbox = [4.8, 51.8, 5.3, 52.3];

    it("op een eiland: het kleinste eiland", () => {
        const area = landmassArea([island, islet], 52.025, 5.025, bbox);
        expect(turf.area(area)).toBeCloseTo(turf.area(islet));
    });

    it("op het vasteland: alles behalve de eilanden", () => {
        const area = landmassArea([island], 51.9, 4.9, bbox);
        expect(turf.booleanPointInPolygon([4.9, 51.9], area)).toBe(true);
        expect(turf.booleanPointInPolygon([5.05, 52.05], area)).toBe(false);
    });
});
