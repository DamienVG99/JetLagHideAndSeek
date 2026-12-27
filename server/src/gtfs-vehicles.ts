// Gesimuleerde voertuigposities: waar zou elke rit nu zijn volgens de
// dienstregeling. Zonder lijnvormen in de feed rijdt een voertuig in een
// rechte lijn van halte naar halte (en staat het stil tijdens het oponthoud).
import type { Timetable } from "./gtfs-route.ts";
import { pointAt, type ShapeData } from "./gtfs-shapes.ts";

export type Bounds = {
    south: number;
    west: number;
    north: number;
    east: number;
};

export type SimVehicle = {
    trip: number;
    lat: number;
    lon: number;
    /** Graden, 0 = noord; null als het voertuig op een halte staat zonder richting. */
    bearing: number | null;
    /** Soort vervoer: 0 tram, 1 metro, 2 trein, 3 bus, 4 veer. */
    kind: number;
    line: number;
    /** Volgende halte (index in de haltetabel), of de halte waar het staat. */
    nextStop: number;
    /** Eindhalte van de rit. */
    endStop: number;
    atStop: boolean;
};

/** Langste rit (minuten) per patroon, eenmalig berekend. */
const durations = new WeakMap<Timetable, Float64Array>();
const maxDuration = (tt: Timetable, p: number) => {
    let all = durations.get(tt);
    if (!all) {
        all = new Float64Array(tt.patOffsets.length - 1).fill(-1);
        durations.set(tt, all);
    }
    if (all[p] < 0) {
        let max = 0;
        for (let k = tt.patTripOff[p]; k < tt.patTripOff[p + 1]; k++) {
            const trip = tt.sortedTrips[k];
            const len = tt.patOffsets[p + 1] - tt.patOffsets[p];
            const first = tt.dep[tt.tripBase[trip]];
            const last = tt.arr[tt.tripBase[trip] + len - 1];
            if (last - first > max) max = last - first;
        }
        all[p] = max;
    }
    return all[p];
};

const bearingDeg = (lat1: number, lon1: number, lat2: number, lon2: number) => {
    const dy = lat2 - lat1;
    const dx = (lon2 - lon1) * Math.cos(((lat1 + lat2) / 2) * (Math.PI / 180));
    if (dx === 0 && dy === 0) return null;
    return Math.round(((Math.atan2(dx, dy) * 180) / Math.PI + 360) % 360);
};

/** Plek langs de lijnvorm van een patroon, tussen halte i en i+1; null zonder bruikbare vorm. */
export const alongShape = (
    shapes: ShapeData,
    tt: Timetable,
    pattern: number,
    i: number,
    f: number,
) => {
    const shape = shapes.patShape[pattern];
    if (shape === undefined || shape < 0) return null;
    const base = tt.patOffsets[pattern] + i;
    const a0 = shapes.along[base];
    const a1 = shapes.along[base + 1];
    if (!Number.isFinite(a0) || !Number.isFinite(a1) || a1 < a0) return null;
    const from = shapes.offsets[shape];
    const to = shapes.offsets[shape + 1];
    return pointAt(
        shapes.pts.subarray(from * 2, to * 2),
        shapes.cum.subarray(from, to),
        a0 + (a1 - a0) * f,
    );
};

/**
 * Voertuigen die op `time` (minuten sinds middernacht van de dienstdag) onderweg
 * zijn binnen `bounds`. Stopt bij `limit`.
 */
export const simulateVehicles = (
    tt: Timetable,
    time: number,
    bounds: Bounds,
    limit: number,
    shapes: ShapeData | null = null,
): SimVehicle[] => {
    const out: SimVehicle[] = [];
    const nPat = tt.patOffsets.length - 1;
    const inside = (lat: number, lon: number) =>
        lat >= bounds.south &&
        lat <= bounds.north &&
        lon >= bounds.west &&
        lon <= bounds.east;
    for (let p = 0; p < nPat && out.length < limit; p++) {
        const from = tt.patTripOff[p];
        const to = tt.patTripOff[p + 1];
        if (from === to) continue;
        const len = tt.patOffsets[p + 1] - tt.patOffsets[p];
        const earliest = time - maxDuration(tt, p);
        // Eerste rit die na `time` begint (ritten staan op vertrektijd)
        let lo = from;
        let hi = to;
        while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (tt.dep[tt.tripBase[tt.sortedTrips[mid]]] <= time) lo = mid + 1;
            else hi = mid;
        }
        for (let k = lo - 1; k >= from && out.length < limit; k--) {
            const trip = tt.sortedTrips[k];
            const base = tt.tripBase[trip];
            if (tt.dep[base] < earliest) break;
            if (tt.arr[base + len - 1] < time) continue;
            for (let i = 0; i < len; i++) {
                const stop = tt.patStops[tt.patOffsets[p] + i] >> 2;
                const arrive = tt.arr[base + i];
                const leave = tt.dep[base + i];
                if (time >= arrive && time <= leave) {
                    if (inside(tt.lat[stop], tt.lon[stop]))
                        out.push({
                            trip,
                            lat: tt.lat[stop],
                            lon: tt.lon[stop],
                            bearing: null,
                            kind: tt.patternKind[p],
                            line: tt.tripLine[trip],
                            nextStop: stop,
                            endStop: tt.patStops[tt.patOffsets[p + 1] - 1] >> 2,
                            atStop: true,
                        });
                    break;
                }
                if (
                    i + 1 < len &&
                    time > leave &&
                    time < tt.arr[base + i + 1]
                ) {
                    const next = tt.patStops[tt.patOffsets[p] + i + 1] >> 2;
                    const f = (time - leave) / (tt.arr[base + i + 1] - leave);
                    let lat = tt.lat[stop] + (tt.lat[next] - tt.lat[stop]) * f;
                    let lon = tt.lon[stop] + (tt.lon[next] - tt.lon[stop]) * f;
                    let heading: number | null = bearingDeg(
                        tt.lat[stop],
                        tt.lon[stop],
                        tt.lat[next],
                        tt.lon[next],
                    );
                    // Met lijnvorm: volg het echte spoor of de weg
                    const on = shapes ? alongShape(shapes, tt, p, i, f) : null;
                    if (on) {
                        lat = on.lat;
                        lon = on.lon;
                        heading = on.bearing ?? heading;
                    }
                    if (inside(lat, lon))
                        out.push({
                            trip,
                            lat,
                            lon,
                            bearing: heading,
                            kind: tt.patternKind[p],
                            line: tt.tripLine[trip],
                            nextStop: next,
                            endStop: tt.patStops[tt.patOffsets[p + 1] - 1] >> 2,
                            atStop: false,
                        });
                    break;
                }
            }
        }
    }
    return out;
};

export type TripRoute = {
    /** Haltes van de rit met tijden (minuten sinds middernacht). */
    stops: { stop: number; arr: number; dep: number }[];
    /** Lijn over het echte spoor of de weg (of rechte stukken zonder lijnvorm). */
    path: [number, number][];
};

/** Hele route van een rit, voor de lijn op de kaart en de lijst met haltes. */
export const tripRoute = (
    tt: Timetable,
    trip: number,
    shapes: ShapeData | null,
    /** Alleen het deel van instappen tot uitstappen (plek in het patroon). */
    range?: { from: number; to: number },
): TripRoute | null => {
    if (!Number.isInteger(trip) || trip < 0 || trip >= tt.tripPattern.length)
        return null;
    const p = tt.tripPattern[trip];
    const first = tt.patOffsets[p];
    const len = tt.patOffsets[p + 1] - first;
    const base = tt.tripBase[trip];
    const stops = [];
    const path: [number, number][] = [];
    const r5 = (n: number) => Math.round(n * 1e5) / 1e5;
    const start = range ? Math.max(0, range.from) : 0;
    const end = range ? Math.min(len - 1, range.to) : len - 1;
    for (let i = start; i <= end; i++) {
        const stop = tt.patStops[first + i] >> 2;
        stops.push({ stop, arr: tt.arr[base + i], dep: tt.dep[base + i] });
        if (i === start) path.push([r5(tt.lat[stop]), r5(tt.lon[stop])]);
        if (i + 1 > end) continue;
        const next = tt.patStops[first + i + 1] >> 2;
        // Tussenpunten van de lijnvorm tussen deze twee haltes
        const shape = shapes?.patShape[p] ?? -1;
        const a0 = shapes?.along[first + i];
        const a1 = shapes?.along[first + i + 1];
        if (
            shapes &&
            shape >= 0 &&
            a0 !== undefined &&
            a1 !== undefined &&
            Number.isFinite(a0) &&
            Number.isFinite(a1) &&
            a1 > a0
        ) {
            const from = shapes.offsets[shape];
            const to = shapes.offsets[shape + 1];
            for (let k = from; k < to; k++) {
                const d = shapes.cum[k];
                if (d > a0 && d < a1)
                    path.push([
                        r5(shapes.pts[2 * k]),
                        r5(shapes.pts[2 * k + 1]),
                    ]);
            }
        }
        path.push([r5(tt.lat[next]), r5(tt.lon[next])]);
    }
    return { stops, path };
};
