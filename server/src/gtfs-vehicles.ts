// Gesimuleerde voertuigposities: waar zou elke rit nu zijn volgens de
// dienstregeling. Zonder lijnvormen in de feed rijdt een voertuig in een
// rechte lijn van halte naar halte (en staat het stil tijdens het oponthoud).
import type { Timetable } from "./gtfs-route.ts";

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

/**
 * Voertuigen die op `time` (minuten sinds middernacht van de dienstdag) onderweg
 * zijn binnen `bounds`. Stopt bij `limit`.
 */
export const simulateVehicles = (
    tt: Timetable,
    time: number,
    bounds: Bounds,
    limit: number,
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
                    const lat =
                        tt.lat[stop] + (tt.lat[next] - tt.lat[stop]) * f;
                    const lon =
                        tt.lon[stop] + (tt.lon[next] - tt.lon[stop]) * f;
                    if (inside(lat, lon))
                        out.push({
                            trip,
                            lat,
                            lon,
                            bearing: bearingDeg(
                                tt.lat[stop],
                                tt.lon[stop],
                                tt.lat[next],
                                tt.lon[next],
                            ),
                            kind: tt.patternKind[p],
                            line: tt.tripLine[trip],
                            nextStop: next,
                            atStop: false,
                        });
                    break;
                }
            }
        }
    }
    return out;
};
