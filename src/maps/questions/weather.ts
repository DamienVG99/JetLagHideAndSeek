// Weer-vragen op de kaart: de momentopname van het weer (zoals op het moment
// van vragen) wordt over het speelgebied geïnterpoleerd; het antwoord "hoger"
// of "lager" dan de zoekers houdt de zone over waar dat klopt.
import * as turf from "@turf/turf";
import type { Feature, MultiPolygon, Polygon } from "geojson";

import { modifyMapDataAsync } from "@/maps/geo-utils";

const CELLS = 40;

/** De zone waar het weer hoger (of lager) is dan `value`, uit een grof raster. */
export const weatherArea = (
    grid: [number, number, number][],
    bbox: number[],
    value: number,
    higher: boolean,
): Feature<Polygon | MultiPolygon> | null => {
    if (grid.length < 4) return null;
    const points = turf.featureCollection(
        grid.map(([lat, lng, v]) => turf.point([lng, lat], { v })),
    );
    const width = turf.distance([bbox[0], bbox[1]], [bbox[2], bbox[1]]);
    const height = turf.distance([bbox[0], bbox[1]], [bbox[0], bbox[3]]);
    const cell = Math.max(Math.max(width, height) / CELLS, 0.5);
    const pad = turf.bbox(
        turf.buffer(turf.bboxPolygon(bbox as any), cell * 2)!,
    );
    const field = turf.interpolate(points, cell, {
        gridType: "point",
        property: "v",
        units: "kilometers",
        weight: 2,
        bbox: pad as any,
    });
    const values = field.features.map((f) => f.properties?.v as number);
    const min = Math.min(...values, value) - 1;
    const max = Math.max(...values, value) + 1;
    const bands = turf.isobands(
        field as any,
        higher ? [value, max] : [min, value],
        { zProperty: "v" },
    );
    return bands.features[0] ?? null;
};

/** Houd van het speelgebied alleen de zone over die bij het antwoord past. */
export const adjustPerWeather = async (
    grid: [number, number, number][],
    value: number,
    higher: boolean,
    mapData: any,
) => {
    const bbox = turf.bbox(mapData);
    const area = weatherArea(grid, bbox, value, higher);
    if (!area || !area.geometry?.coordinates?.length) return mapData;
    return modifyMapDataAsync(mapData, area, true);
};
