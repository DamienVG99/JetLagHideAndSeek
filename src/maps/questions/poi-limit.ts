import * as turf from "@turf/turf";
import type { Feature, Point } from "geojson";

/**
 * Bij matching bepaalt alleen de omgeving van de zoekers de Voronoi-cel: een
 * cel wordt begrensd door de buren eromheen. Daarom rekenen we met de
 * dichtstbijzijnde punten in plaats van alle punten in het speelgebied.
 */
export const MATCHING_MAX_POIS = 400;

/** Bij measuring tellen alle punten mee (de cirkels worden samengevoegd). */
export const MEASURING_MAX_POIS = 5000;

/** De `max` punten die het dichtst bij (lat, lng) liggen. */
export const nearestPois = (
    points: Feature<Point>[],
    lat: number,
    lng: number,
    max: number = MATCHING_MAX_POIS,
): Feature<Point>[] => {
    if (points.length <= max) return points;
    const from = turf.point([lng, lat]);
    return points
        .map((p) => ({ p, d: turf.distance(from, p) }))
        .sort((a, b) => a.d - b.d)
        .slice(0, max)
        .map((x) => x.p);
};
