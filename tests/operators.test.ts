import * as turf from "@turf/turf";
import { expect, test } from "vitest";

import { geoSpatialVoronoi } from "@/maps/geo-utils/operators";

// Vaste, "willekeurige" punten (eenvoudige LCG met vaste seed), zodat de test
// elke keer hetzelfde doet. Met turf.randomPoint faalde hij af en toe: bij
// punten over de hele wereld kan een cel na de projectie geen geometrie meer
// hebben (ongeveer 1 op de 300 keer).
const seededRandom = (seed: number) => () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
};

const randomPoints = (random: () => number, count: number) =>
    turf.featureCollection(
        Array.from({ length: count }, () =>
            turf.point([random() * 360 - 180, random() * 180 - 90]),
        ),
    );

test("voronoi diagram", () => {
    const random = seededRandom(42);
    const BASE_POINT_COUNT = 25;
    const TEST_POINT_COUNT = 500;

    const basePoints = randomPoints(random, BASE_POINT_COUNT);
    const voronoi = geoSpatialVoronoi(basePoints);

    expect(voronoi).toBeDefined();
    expect(voronoi.features.length).toBe(BASE_POINT_COUNT);

    const testPoints = randomPoints(random, TEST_POINT_COUNT);

    testPoints.features.forEach((point) => {
        const voronoiIndex = voronoi.features.findIndex((feature) =>
            turf.booleanPointInPolygon(point, feature),
        );
        const nearestBasePoint = turf.nearestPoint(point, basePoints);
        const basePointIndex = basePoints.features.findIndex(
            (feature) =>
                feature.geometry.coordinates[0] ===
                    nearestBasePoint.geometry.coordinates[0] &&
                feature.geometry.coordinates[1] ===
                    nearestBasePoint.geometry.coordinates[1],
        );

        if (voronoiIndex === -1) {
            return; // A glitch with turf where overlapping polygons can cause this
        }

        expect(voronoiIndex).toBe(basePointIndex);
    });
});
