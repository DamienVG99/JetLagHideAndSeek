import * as turf from "@turf/turf";
import { describe, expect, it } from "vitest";

import { areaBelow, decodeTerrarium, zoomFor } from "@/maps/api/elevation";

describe("hoogte", () => {
    it("leest Terrarium-kleuren", () => {
        // 32768 = zeeniveau
        expect(decodeTerrarium(128, 0, 0)).toBe(0);
        expect(decodeTerrarium(128, 10, 128)).toBeCloseTo(10.5);
        expect(decodeTerrarium(127, 251, 0)).toBe(-5);
    });

    it("kiest een zoom met weinig tegels", () => {
        const z = zoomFor([4.7, 52.2, 5.2, 52.5]);
        expect(z).toBeGreaterThan(5);
        expect(z).toBeLessThanOrEqual(12);
    });

    it("vindt het deel dat lager ligt", () => {
        // Helling: west laag, oost hoog
        const bbox = [5.0, 52.0, 5.2, 52.1];
        const slope = (_lat: number, lng: number) => (lng - 5.0) * 1000;
        const lower = areaBelow(bbox, slope, 100); // grens op lng 5.1
        expect(turf.booleanPointInPolygon([5.05, 52.05], lower)).toBe(true);
        expect(turf.booleanPointInPolygon([5.15, 52.05], lower)).toBe(false);
        // Alles hoger: leeg vlak
        const none = areaBelow(bbox, slope, -50);
        expect(turf.booleanPointInPolygon([5.05, 52.05], none as any)).toBe(
            false,
        );
    });
});
