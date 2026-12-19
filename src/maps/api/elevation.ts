// Hoogte boven zeeniveau uit open hoogtetegels (Terrarium-formaat, AWS Open
// Data "Terrain Tiles"). Voor de zeeniveauvraag: welk deel van het speelgebied
// ligt lager dan de zoekers?
import * as turf from "@turf/turf";
import type { Feature, MultiPolygon, Polygon } from "geojson";
import _ from "lodash";

export const TERRAIN_TILES =
    "https://s3.amazonaws.com/elevation-tiles-prod/terrarium";
const TILE_SIZE = 256;
const MAX_TILES = 16;
const MAX_ZOOM = 12;
/** Aantal rasterpunten langs de langste kant van het gebied. */
const GRID_POINTS = 140;

/** Hoogte in meters uit de kleur van een Terrarium-pixel. */
export const decodeTerrarium = (r: number, g: number, b: number) =>
    r * 256 + g + b / 256 - 32768;

const lngToX = (lng: number, z: number) => ((lng + 180) / 360) * 2 ** z;
const latToY = (lat: number, z: number) => {
    const rad = (lat * Math.PI) / 180;
    return (
        ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) *
        2 ** z
    );
};

/** Hoogste zoom waarbij het gebied in hooguit MAX_TILES tegels past. */
export const zoomFor = (bbox: number[]) => {
    for (let z = MAX_ZOOM; z > 0; z--) {
        const w =
            Math.floor(lngToX(bbox[2], z)) - Math.floor(lngToX(bbox[0], z)) + 1;
        const h =
            Math.floor(latToY(bbox[1], z)) - Math.floor(latToY(bbox[3], z)) + 1;
        if (w * h <= MAX_TILES) return z;
    }
    return 0;
};

const fetchTile = _.memoize(
    async (z: number, x: number, y: number): Promise<Float32Array> => {
        const res = await fetch(`${TERRAIN_TILES}/${z}/${x}/${y}.png`);
        if (!res.ok) throw new Error(`Elevation tile ${z}/${x}/${y}`);
        const bitmap = await createImageBitmap(await res.blob());
        const canvas = new OffscreenCanvas(TILE_SIZE, TILE_SIZE);
        const ctx = canvas.getContext("2d")!;
        ctx.drawImage(bitmap, 0, 0);
        const { data } = ctx.getImageData(0, 0, TILE_SIZE, TILE_SIZE);
        const heights = new Float32Array(TILE_SIZE * TILE_SIZE);
        for (let i = 0; i < heights.length; i++) {
            heights[i] = decodeTerrarium(
                data[i * 4],
                data[i * 4 + 1],
                data[i * 4 + 2],
            );
        }
        return heights;
    },
    (z, x, y) => `${z}/${x}/${y}`,
);

export type ElevationLookup = (lat: number, lng: number) => number;

/** Hoogtes voor een gebied: laadt de tegels en geeft een opzoekfunctie. */
export const loadElevation = async (
    bbox: number[],
): Promise<ElevationLookup> => {
    const z = zoomFor(bbox);
    const x0 = Math.floor(lngToX(bbox[0], z));
    const x1 = Math.floor(lngToX(bbox[2], z));
    const y0 = Math.floor(latToY(bbox[3], z));
    const y1 = Math.floor(latToY(bbox[1], z));
    const tiles = new Map<string, Float32Array>();
    const jobs: Promise<void>[] = [];
    for (let x = x0; x <= x1; x++) {
        for (let y = y0; y <= y1; y++) {
            jobs.push(
                fetchTile(z, x, y).then((t) => {
                    tiles.set(`${x}/${y}`, t);
                }),
            );
        }
    }
    await Promise.all(jobs);
    return (lat, lng) => {
        const fx = lngToX(lng, z);
        const fy = latToY(lat, z);
        const tile = tiles.get(`${Math.floor(fx)}/${Math.floor(fy)}`);
        if (!tile) return NaN;
        const px = Math.min(
            TILE_SIZE - 1,
            Math.floor((fx - Math.floor(fx)) * TILE_SIZE),
        );
        const py = Math.min(
            TILE_SIZE - 1,
            Math.floor((fy - Math.floor(fy)) * TILE_SIZE),
        );
        return tile[py * TILE_SIZE + px];
    };
};

/**
 * Het deel van `bbox` waar de hoogte (meters) tussen `low` en `high` ligt,
 * als vlak. Los van het laden van tegels, zodat het te testen is.
 */
export const areaBetween = (
    bbox: number[],
    elevation: ElevationLookup,
    low: number,
    high: number,
): Feature<Polygon | MultiPolygon> => {
    const width = turf.distance([bbox[0], bbox[1]], [bbox[2], bbox[1]]);
    const height = turf.distance([bbox[0], bbox[1]], [bbox[0], bbox[3]]);
    const cell = Math.max(Math.max(width, height) / GRID_POINTS, 0.02);
    const outer = turf.bbox(
        turf.buffer(turf.bboxPolygon(bbox as any), cell * 2)!,
    );
    const grid = turf.pointGrid(outer as any, cell, {
        units: "kilometers",
    });
    for (const point of grid.features) {
        const [lng, lat] = point.geometry.coordinates;
        let h = elevation(lat, lng);
        if (Number.isNaN(h)) h = high + 1e6; // onbekend: niet in de band
        point.properties = { elevation: h };
    }
    const bands = turf.isobands(grid as any, [low, high], {
        zProperty: "elevation",
    });
    const band = bands.features[0];
    return band ?? turf.multiPolygon([]);
};

/** De hoogteband rond `height`: ±`fraction` (standaard 30%), minstens 1 m breed. */
export const elevationBand = (height: number, fraction = 0.3) => {
    const margin = Math.max(Math.abs(height) * fraction, 1);
    return [height - margin, height + margin] as const;
};

/**
 * Het deel van `bbox` dat lager ligt dan `threshold` (meters), als vlak.
 * Los van het laden van tegels, zodat het te testen is.
 */
export const areaBelow = (
    bbox: number[],
    elevation: ElevationLookup,
    threshold: number,
): Feature<Polygon | MultiPolygon> => {
    const width = turf.distance([bbox[0], bbox[1]], [bbox[2], bbox[1]]);
    const height = turf.distance([bbox[0], bbox[1]], [bbox[0], bbox[3]]);
    const cell = Math.max(Math.max(width, height) / GRID_POINTS, 0.02);
    // Rand eromheen, zodat de banden aan de rand van het gebied sluiten.
    const outer = turf.bbox(
        turf.buffer(turf.bboxPolygon(bbox as any), cell * 2)!,
    );
    const grid = turf.pointGrid(outer as any, cell, {
        units: "kilometers",
    });
    let min = Infinity;
    for (const point of grid.features) {
        const [lng, lat] = point.geometry.coordinates;
        let h = elevation(lat, lng);
        if (Number.isNaN(h)) h = threshold + 1e6; // onbekend: niet "lager"
        point.properties = { elevation: h };
        min = Math.min(min, h);
    }
    if (!(min < threshold)) return turf.multiPolygon([]);
    const bands = turf.isobands(grid as any, [min - 1, threshold], {
        zProperty: "elevation",
    });
    const band = bands.features[0];
    return band ?? turf.multiPolygon([]);
};
