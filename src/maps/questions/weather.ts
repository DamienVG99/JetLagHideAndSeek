// Weer-vragen op de kaart: de momentopname van het weer (zoals op het moment
// van vragen) wordt over het speelgebied geïnterpoleerd; het antwoord "hoger"
// of "lager" dan de zoekers houdt de zone over waar dat klopt.
import * as turf from "@turf/turf";
import type { Feature, MultiPolygon, Polygon } from "geojson";

import { modifyMapDataAsync } from "@/maps/geo-utils";

const CELLS = 40;

/**
 * Het gebied van de momentopname: de uitersten van het raster met een
 * rasterstap extra. Overal daarbuiten weten we niets, dus daar geen zone.
 */
export const gridBbox = (grid: [number, number, number][]) => {
    const lats = grid.map((p) => p[0]);
    const lngs = grid.map((p) => p[1]);
    const stepLat = (Math.max(...lats) - Math.min(...lats)) / 9 || 0.1;
    const stepLng = (Math.max(...lngs) - Math.min(...lngs)) / 9 || 0.1;
    return [
        Math.min(...lngs) - stepLng / 2,
        Math.min(...lats) - stepLat / 2,
        Math.max(...lngs) + stepLng / 2,
        Math.max(...lats) + stepLat / 2,
    ];
};

/**
 * De zone waar het weer hoger (of lager) is dan `value`, uit een grof raster.
 * `at` is de plek van de zoekers met hun gemeten waarde: die telt als extra
 * punt, zodat de zone op hun eigen meting aansluit.
 */
export const weatherArea = (
    rawGrid: [number, number, number][],
    value: number,
    higher: boolean,
    at?: [number, number],
): Feature<Polygon | MultiPolygon> | null => {
    if (rawGrid.length < 4) return null;
    const bbox = gridBbox(rawGrid);
    const grid: [number, number, number][] = at
        ? [...rawGrid, [at[0], at[1], value]]
        : rawGrid;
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

/** Valt deze plek in de zone die bij het antwoord hoort? */
export const inWeatherZone = (
    grid: [number, number, number][],
    value: number,
    higher: boolean,
    at: [number, number] | undefined,
    lat: number,
    lng: number,
) => {
    const area = weatherArea(grid, value, higher, at);
    return !!area && turf.booleanPointInPolygon(turf.point([lng, lat]), area);
};

/** Houd van het speelgebied alleen de zone over die bij het antwoord past. */
export const adjustPerWeather = async (
    grid: [number, number, number][],
    value: number,
    higher: boolean,
    at: [number, number] | undefined,
    mapData: any,
) => {
    const area = weatherArea(grid, value, higher, at);
    if (!area || !area.geometry?.coordinates?.length) return mapData;
    return modifyMapDataAsync(mapData, area, true);
};
