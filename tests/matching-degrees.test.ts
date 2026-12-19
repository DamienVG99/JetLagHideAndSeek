import * as turf from "@turf/turf";
import { describe, expect, it } from "vitest";

import { areaBetween, elevationBand } from "@/maps/api/elevation";
import { degreeStrip } from "@/maps/questions/matching";

const inside = (strip: any, lng: number, lat: number) =>
    turf.booleanPointInPolygon(turf.point([lng, lat]), strip);

describe("graadstrook", () => {
    const bbox = [3, 50, 7, 54];
    it("zelfde hele graad zonder afronden", () => {
        const strip = degreeStrip("lng", 5.0001, bbox);
        expect(inside(strip, 5.9999, 52)).toBe(true);
        expect(inside(strip, 4.9999, 52)).toBe(false);
        expect(inside(strip, 6.0001, 52)).toBe(false);
    });
    it("een decimaal extra voor kleine spellen", () => {
        const strip = degreeStrip("lat", 52.15, bbox, 1);
        expect(inside(strip, 5, 52.1)).toBe(true);
        expect(inside(strip, 5, 52.199)).toBe(true);
        expect(inside(strip, 5, 52.21)).toBe(false);
    });
    it("negatieve graden gaan naar beneden", () => {
        const strip = degreeStrip("lng", -0.5, [-2, 50, 2, 54]);
        expect(inside(strip, -0.9, 52)).toBe(true);
        expect(inside(strip, 0.1, 52)).toBe(false);
    });
});

describe("hoogteband", () => {
    it("±30% van de hoogte", () => {
        const [lo, hi] = elevationBand(100);
        expect(lo).toBeCloseTo(70);
        expect(hi).toBeCloseTo(130);
    });
    it("minstens 1 m aan weerszijden", () => {
        expect(elevationBand(0)).toEqual([-1, 1]);
    });
    it("vlak met de punten in de band", () => {
        // Helling: hoogte neemt toe met de lengtegraad (10 m per 0,1 graad)
        const lookup = (_lat: number, lng: number) => (lng - 5) * 100;
        const [lo, hi] = [5, 15];
        const area = areaBetween([5, 52, 5.5, 52.3], lookup, lo, hi);
        expect(turf.booleanPointInPolygon(turf.point([5.1, 52.1]), area)).toBe(
            true,
        );
        expect(turf.booleanPointInPolygon(turf.point([5.4, 52.1]), area)).toBe(
            false,
        );
    });
});
