// Reisplanner: welke haltes zijn te bereiken vanaf een punt, binnen een
// tijdsbudget, met OV én lopen. RAPTOR (rondes per overstap) met loopverbin-
// dingen tussen haltes in de buurt. Loopafstand is hemelsbreed maal een
// omwegfactor.
import { type RawTimetable } from "./gtfs-timetable.ts";

export const DETOUR = 1.3;
const CELL_LAT = 0.02;
const CELL_LON = 0.03;
const M_PER_DEG_LAT = 110_540;

export type Timetable = {
    stops: number;
    lat: Float64Array;
    lon: Float64Array;
    patStops: Uint32Array;
    patOffsets: Uint32Array;
    patTripOff: Uint32Array;
    sortedTrips: Uint32Array;
    tripBase: Uint32Array;
    tripPattern: Uint32Array;
    tripLine: Uint32Array;
    /** Soort vervoer per patroon (0 tram, 1 metro, 2 trein, 3 bus, 4 veer). */
    patternKind: Uint8Array;
    /** Per halte: bitmasker van de soorten vervoer die er stoppen (zelfde bits als `modes`). */
    stopModes: Uint8Array;
    arr: Uint16Array;
    dep: Uint16Array;
    entryOff: Uint32Array;
    entryPattern: Uint32Array;
    entryPos: Uint32Array;
    grid: Map<number, Int32Array>;
};

const cellKey = (cy: number, cx: number) =>
    (cy + 10_000) * 40_000 + (cx + 20_000);

export const buildTimetable = (
    raw: RawTimetable,
    coords: { lat: number; lon: number }[],
    /** Soort vervoer per lijn; zonder dit telt alles als bus. */
    lineKinds: ArrayLike<number> = [],
): Timetable => {
    const stops = coords.length;
    const lat = Float64Array.from(coords, (c) => c.lat);
    const lon = Float64Array.from(coords, (c) => c.lon);
    const nTrips = raw.tripProfile.length;
    const nPat = raw.patOffsets.length - 1;
    const tripPattern = new Uint32Array(nTrips);
    const tripBase = new Uint32Array(nTrips + 1);
    for (let t = 0; t < nTrips; t++) {
        const p = raw.profPattern[raw.tripProfile[t]];
        tripPattern[t] = p;
        tripBase[t + 1] =
            tripBase[t] + raw.patOffsets[p + 1] - raw.patOffsets[p];
    }
    const arr = new Uint16Array(tripBase[nTrips]);
    const dep = new Uint16Array(tripBase[nTrips]);
    for (let t = 0; t < nTrips; t++) {
        const prof = raw.tripProfile[t];
        const d0 = raw.profOffsets[prof];
        const len = tripBase[t + 1] - tripBase[t];
        const start = raw.tripStart[t];
        for (let i = 0; i < len; i++) {
            arr[tripBase[t] + i] = Math.min(
                65535,
                start + raw.profDeltas[d0 + 2 * i],
            );
            dep[tripBase[t] + i] = Math.min(
                65535,
                start + raw.profDeltas[d0 + 2 * i + 1],
            );
        }
    }
    // Ritten per patroon, op vertrektijd bij de eerste halte
    const order = Array.from({ length: nTrips }, (_, i) => i).sort(
        (a, b) =>
            tripPattern[a] - tripPattern[b] ||
            dep[tripBase[a]] - dep[tripBase[b]],
    );
    const sortedTrips = Uint32Array.from(order);
    const patTripOff = new Uint32Array(nPat + 1);
    for (let t = 0; t < nTrips; t++) patTripOff[tripPattern[t] + 1]++;
    for (let p = 0; p < nPat; p++) patTripOff[p + 1] += patTripOff[p];

    // Welke patronen komen langs een halte (en op welke plek)
    const entryOff = new Uint32Array(stops + 1);
    for (let p = 0; p < nPat; p++)
        for (let i = raw.patOffsets[p]; i < raw.patOffsets[p + 1] - 1; i++)
            entryOff[(raw.patStops[i] >> 2) + 1]++;
    for (let s = 0; s < stops; s++) entryOff[s + 1] += entryOff[s];
    const fill = entryOff.slice(0, stops);
    const entryPattern = new Uint32Array(entryOff[stops]);
    const entryPos = new Uint32Array(entryOff[stops]);
    for (let p = 0; p < nPat; p++)
        for (let k = raw.patOffsets[p]; k < raw.patOffsets[p + 1] - 1; k++) {
            const s = raw.patStops[k] >> 2;
            entryPattern[fill[s]] = p;
            entryPos[fill[s]++] = k - raw.patOffsets[p];
        }

    const patternKind = new Uint8Array(nPat).fill(3);
    for (let p = 0; p < nPat; p++) {
        if (patTripOff[p] === patTripOff[p + 1]) continue;
        const line = raw.tripLine[sortedTrips[patTripOff[p]]];
        patternKind[p] = lineKinds[line] ?? 3;
    }

    const stopModes = new Uint8Array(stops);
    for (let s = 0; s < stops; s++)
        for (let k = entryOff[s]; k < entryOff[s + 1]; k++)
            stopModes[s] |= 1 << patternKind[entryPattern[k]];
    // De laatste halte van een patroon staat niet in de ingangen; die telt ook mee.
    for (let p = 0; p < nPat; p++) {
        if (patTripOff[p] === patTripOff[p + 1]) continue;
        const last = raw.patStops[raw.patOffsets[p + 1] - 1] >> 2;
        stopModes[last] |= 1 << patternKind[p];
    }

    const cells = new Map<number, number[]>();
    for (let s = 0; s < stops; s++) {
        const key = cellKey(
            Math.floor(lat[s] / CELL_LAT),
            Math.floor(lon[s] / CELL_LON),
        );
        const list = cells.get(key);
        if (list) list.push(s);
        else cells.set(key, [s]);
    }
    const grid = new Map<number, Int32Array>();
    for (const [key, list] of cells) grid.set(key, Int32Array.from(list));

    return {
        stops,
        lat,
        lon,
        patStops: raw.patStops,
        patOffsets: raw.patOffsets,
        patTripOff,
        sortedTrips,
        tripBase,
        tripPattern,
        tripLine: raw.tripLine,
        patternKind,
        stopModes,
        arr,
        dep,
        entryOff,
        entryPattern,
        entryPos,
        grid,
    };
};

export type ReachParams = {
    lat: number;
    lon: number;
    /** Starttijd in minuten sinds middernacht. */
    time: number;
    /** Tijdsbudget in minuten. */
    budget: number;
    walkKmh: number;
    /** Grootste loopafstand tussen haltes (meter, hemelsbreed). */
    maxWalkM: number;
    maxTransfers: number;
    /** Toegestane soorten vervoer als bitmasker (bit 0 tram ... bit 4 veer); standaard alles. */
    modes?: number;
};

const distanceM = (tt: Timetable, s: number, lat: number, lon: number) => {
    const dy = (tt.lat[s] - lat) * M_PER_DEG_LAT;
    const dx = (tt.lon[s] - lon) * Math.cos((lat * Math.PI) / 180) * 111_320;
    return Math.hypot(dx, dy);
};

/** Haltes binnen `radiusM` (hemelsbreed) van een punt. */
const nearby = (tt: Timetable, lat: number, lon: number, radiusM: number) => {
    const out: number[] = [];
    const ry = Math.ceil(radiusM / (CELL_LAT * M_PER_DEG_LAT));
    const rx = Math.ceil(
        radiusM / (CELL_LON * 111_320 * Math.cos((lat * Math.PI) / 180)),
    );
    const cy = Math.floor(lat / CELL_LAT);
    const cx = Math.floor(lon / CELL_LON);
    for (let y = cy - ry; y <= cy + ry; y++)
        for (let x = cx - rx; x <= cx + rx; x++) {
            const cell = tt.grid.get(cellKey(y, x));
            if (!cell) continue;
            for (const s of cell)
                if (distanceM(tt, s, lat, lon) <= radiusM) out.push(s);
        }
    return out;
};

export type Reach = {
    tt: Timetable;
    params: ReachParams;
    tau: Float64Array;
    kind: Uint8Array; // 0 niet, 1 lopen vanaf start, 2 lopen vanaf halte, 3 OV
    from: Int32Array; // vorige halte (kind 2)
    trip: Int32Array; // rit (kind 3)
    boardPos: Int32Array;
    alightPos: Int32Array;
    transfers: Uint8Array;
    /** Totaal gelopen meters (met omweg) op de reis hierheen. */
    walkM: Float64Array;
};

export const reach = (tt: Timetable, params: ReachParams): Reach => {
    const n = tt.stops;
    const tau = new Float64Array(n).fill(Infinity);
    const kind = new Uint8Array(n);
    const from = new Int32Array(n).fill(-1);
    const trip = new Int32Array(n).fill(-1);
    const boardPos = new Int32Array(n);
    const alightPos = new Int32Array(n);
    const transfers = new Uint8Array(n);
    const walkM = new Float64Array(n);
    const modes = params.modes ?? 31;
    const limit = params.time + params.budget;
    const minPerM = DETOUR / ((params.walkKmh * 1000) / 60);

    // Lopen vanaf het startpunt
    let marked: number[] = [];
    const startRadius = params.budget / minPerM;
    for (const s of nearby(tt, params.lat, params.lon, startRadius)) {
        const t =
            params.time + distanceM(tt, s, params.lat, params.lon) * minPerM;
        if (t <= limit && t < tau[s]) {
            tau[s] = t;
            kind[s] = 1;
            walkM[s] = distanceM(tt, s, params.lat, params.lon) * DETOUR;
            marked.push(s);
        }
    }

    const rounds = Math.max(1, Math.min(10, params.maxTransfers + 1));
    for (let round = 1; round <= rounds && marked.length; round++) {
        // Patronen die langs een gemarkeerde halte komen, vanaf de vroegste plek
        const queue = new Map<number, number>();
        for (const s of marked)
            for (let k = tt.entryOff[s]; k < tt.entryOff[s + 1]; k++) {
                const p = tt.entryPattern[k];
                if (!(modes & (1 << tt.patternKind[p]))) continue;
                const pos = tt.entryPos[k];
                const old = queue.get(p);
                if (old === undefined || pos < old) queue.set(p, pos);
            }
        const improved: number[] = [];
        const seen = new Uint8Array(n);
        for (const [p, first] of queue) {
            const off = tt.patOffsets[p];
            const len = tt.patOffsets[p + 1] - off;
            const a = tt.patTripOff[p];
            const b = tt.patTripOff[p + 1];
            let cur = -1; // plek in sortedTrips
            let curBoard = 0;
            let curWalk = 0;
            for (let i = first; i < len; i++) {
                const code = tt.patStops[off + i];
                const s = code >> 2;
                if (cur >= 0 && !(code & 2)) {
                    const arrival =
                        tt.arr[tt.tripBase[tt.sortedTrips[cur]] + i];
                    if (arrival < tau[s] && arrival <= limit) {
                        tau[s] = arrival;
                        kind[s] = 3;
                        trip[s] = tt.sortedTrips[cur];
                        boardPos[s] = curBoard;
                        alightPos[s] = i;
                        transfers[s] = round - 1;
                        walkM[s] = curWalk;
                        if (!seen[s]) {
                            seen[s] = 1;
                            improved.push(s);
                        }
                    }
                }
                if (!(code & 1) && i < len - 1 && tau[s] <= limit) {
                    // Vroegste rit die na onze aankomst vertrekt (niet later dan de huidige)
                    let lo = a;
                    let hi = cur >= 0 ? cur : b - 1;
                    let found = -1;
                    while (lo <= hi) {
                        const mid = (lo + hi) >> 1;
                        if (
                            tt.dep[tt.tripBase[tt.sortedTrips[mid]] + i] >=
                            tau[s]
                        ) {
                            found = mid;
                            hi = mid - 1;
                        } else lo = mid + 1;
                    }
                    if (found >= 0 && (cur < 0 || found < cur)) {
                        cur = found;
                        curBoard = i;
                        curWalk = walkM[s];
                    }
                }
            }
        }
        // Lopen tussen haltes in de buurt
        const next: number[] = [...improved];
        const marks = new Uint8Array(n);
        for (const s of improved) marks[s] = 1;
        for (const s of improved) {
            for (const nb of nearby(
                tt,
                tt.lat[s],
                tt.lon[s],
                params.maxWalkM,
            )) {
                if (nb === s) continue;
                const t =
                    tau[s] + distanceM(tt, nb, tt.lat[s], tt.lon[s]) * minPerM;
                if (t < tau[nb] && t <= limit) {
                    tau[nb] = t;
                    kind[nb] = 2;
                    from[nb] = s;
                    transfers[nb] = transfers[s];
                    walkM[nb] =
                        walkM[s] +
                        distanceM(tt, nb, tt.lat[s], tt.lon[s]) * DETOUR;
                    if (!marks[nb]) {
                        marks[nb] = 1;
                        next.push(nb);
                    }
                }
            }
        }
        marked = next;
    }
    return {
        tt,
        params,
        tau,
        kind,
        from,
        trip,
        boardPos,
        alightPos,
        transfers,
        walkM,
    };
};

export type Leg =
    | {
          type: "walk";
          from: { stop: number | null; lat: number; lon: number };
          to: { stop: number; lat: number; lon: number };
          minutes: number;
          meters: number;
      }
    | {
          type: "transit";
          line: number;
          /** Rit en plekken in het patroon, om de lijnvorm op te zoeken. */
          trip: number;
          boardPos: number;
          alightPos: number;
          from: { stop: number; lat: number; lon: number };
          to: { stop: number; lat: number; lon: number };
          dep: number;
          arr: number;
          stops: number;
      };

/** De reis naar een halte als lijst etappes. */
export const journeyTo = (r: Reach, target: number): Leg[] | null => {
    const { tt } = r;
    if (r.kind[target] === 0) return null;
    const minPerM = DETOUR / ((r.params.walkKmh * 1000) / 60);
    const point = (s: number) => ({ stop: s, lat: tt.lat[s], lon: tt.lon[s] });
    const legs: Leg[] = [];
    let s = target;
    for (let guard = 0; guard < 60; guard++) {
        const k = r.kind[s];
        if (k === 1) {
            const meters =
                distanceM(tt, s, r.params.lat, r.params.lon) * DETOUR;
            legs.unshift({
                type: "walk",
                from: { stop: null, lat: r.params.lat, lon: r.params.lon },
                to: point(s),
                minutes: (meters / DETOUR) * minPerM,
                meters: Math.round(meters),
            });
            return legs;
        }
        if (k === 2) {
            const f = r.from[s];
            const meters = distanceM(tt, s, tt.lat[f], tt.lon[f]) * DETOUR;
            legs.unshift({
                type: "walk",
                from: point(f),
                to: point(s),
                minutes: (meters / DETOUR) * minPerM,
                meters: Math.round(meters),
            });
            s = f;
            continue;
        }
        if (k === 3) {
            const t = r.trip[s];
            const p = tt.tripPattern[t];
            const off = tt.patOffsets[p];
            const board = tt.patStops[off + r.boardPos[s]] >> 2;
            legs.unshift({
                type: "transit",
                line: tt.tripLine[t],
                trip: t,
                boardPos: r.boardPos[s],
                alightPos: r.alightPos[s],
                from: point(board),
                to: point(s),
                dep: tt.dep[tt.tripBase[t] + r.boardPos[s]],
                arr: tt.arr[tt.tripBase[t] + r.alightPos[s]],
                stops: r.alightPos[s] - r.boardPos[s],
            });
            s = board;
            continue;
        }
        return null;
    }
    return null;
};
