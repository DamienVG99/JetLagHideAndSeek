import * as turf from "@turf/turf";
import type { Feature, MultiPolygon, Point, Polygon } from "geojson";
import _ from "lodash";

import { polyGeoJSON } from "@/lib/context";

import { determineMapBoundaries } from "./overpass";

/** [longitude, latitude, IATA code, name], see scripts/update-airports.mjs */
type AirportRow = [number, number, string, string];

const loadAirports = _.memoize(async (): Promise<AirportRow[]> => {
    const response = await fetch(
        import.meta.env.BASE_URL.replace(/\/?$/, "/") + "airports.json",
    );
    if (!response.ok) {
        loadAirports.cache.clear?.();
        throw new Error(`Could not load airports: ${response.status}`);
    }
    return response.json();
});

/**
 * Commercial airports (scheduled service + IATA code, from OurAirports)
 * inside the playing area. Unlike an OSM query on IATA codes this leaves out
 * military air bases such as Gilze-Rijen, and it needs no Overpass request.
 */
export const findCommercialAirportsInZone = async (): Promise<
    Feature<Point, { iata: string; name: string }>[]
> => {
    const zone = polyGeoJSON.get() ?? (await determineMapBoundaries());
    const polygons = zone.features as Feature<Polygon | MultiPolygon>[];
    const [minX, minY, maxX, maxY] = turf.bbox(zone);

    return (await loadAirports())
        .filter(
            ([lng, lat]) =>
                lng >= minX && lng <= maxX && lat >= minY && lat <= maxY,
        )
        .map(([lng, lat, iata, name]) => turf.point([lng, lat], { iata, name }))
        .filter((point) =>
            polygons.some((polygon) =>
                turf.booleanPointInPolygon(point, polygon),
            ),
        );
};
