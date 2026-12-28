// Draait de reisplanner in een eigen thread: het laden van de dienstregeling
// en het rekenen mogen het spel niet ophouden.
import { readFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { parentPort } from "node:worker_threads";

import {
    buildTimetable,
    journeyTo,
    reach,
    type ReachParams,
    type Timetable,
} from "./gtfs-route.ts";
import { parseTimetable, parseTripIds } from "./gtfs-timetable.ts";
import { parseShapeFile, type ShapeData } from "./gtfs-shapes.ts";
import { type Bounds, simulateVehicles, tripRoute } from "./gtfs-vehicles.ts";

type Loaded = {
    key: string;
    tt: Timetable;
    names: string[];
    shapes: ShapeData | null;
    tripIds: Map<string, number> | null;
    lines: { name: string; kind: number }[];
};
let loaded: Loaded | null = null;
const MAX_STOPS = 8000;

const load = async (
    dbFile: string,
    ttFile: string,
    shapesFile?: string,
    tripIdsFile?: string,
): Promise<Loaded> => {
    const key = `${dbFile}|${ttFile}|${shapesFile ?? ""}|${tripIdsFile ?? ""}`;
    if (loaded?.key === key) return loaded;
    loaded = null; // oude eerst loslaten, zodat het geheugen vrijkomt
    const db = new DatabaseSync(dbFile, { readOnly: true });
    try {
        const rows = db
            .prepare("SELECT id, name, lat, lon FROM stops ORDER BY id")
            .all() as { id: number; name: string; lat: number; lon: number }[];
        const lines = db
            .prepare("SELECT id, name, kind FROM lines ORDER BY id")
            .all() as { id: number; name: string; kind: number }[];
        const tt = buildTimetable(
            parseTimetable(await readFile(ttFile)),
            rows,
            lines.map((l) => l.kind),
        );
        let shapes: ShapeData | null = null;
        if (shapesFile) {
            try {
                shapes = parseShapeFile(await readFile(shapesFile));
            } catch {
                // geen lijnvormen: rechte lijnen tussen haltes
            }
        }
        let tripIds: Map<string, number> | null = null;
        if (tripIdsFile) {
            try {
                tripIds = parseTripIds(await readFile(tripIdsFile));
            } catch {
                // zonder trip_id's geen route voor live voertuigen
            }
        }
        loaded = {
            key,
            tt,
            names: rows.map((r) => r.name),
            shapes,
            tripIds,
            lines,
        };
        return loaded;
    } finally {
        db.close();
    }
};

type Request = {
    id: number;
    op: "reach" | "route" | "vehicles" | "trip";
    dbFile: string;
    ttFile: string;
    shapesFile?: string;
    tripIdsFile?: string;
    tripKey?: string;
    params: ReachParams;
    target?: number;
    trip?: number;
    vehicles?: { time: number; bounds: Bounds; limit: number };
};

parentPort!.on("message", async (msg: Request) => {
    try {
        const data = await load(
            msg.dbFile,
            msg.ttFile,
            msg.shapesFile,
            msg.tripIdsFile,
        );
        if (msg.op === "trip") {
            const trip =
                msg.tripKey !== undefined
                    ? (data.tripIds?.get(msg.tripKey) ?? -1)
                    : Number(msg.trip);
            const route = tripRoute(data.tt, trip, data.shapes);
            parentPort!.postMessage({
                id: msg.id,
                ok: route && {
                    line: data.lines[data.tt.tripLine[trip]]?.name ?? null,
                    kind: data.tt.patternKind[data.tt.tripPattern[trip]],
                    stops: route.stops.map((s) => ({
                        name: data.names[s.stop],
                        arr: s.arr,
                        dep: s.dep,
                    })),
                    path: route.path,
                },
            });
            return;
        }
        if (msg.op === "vehicles") {
            const { time, bounds, limit } = msg.vehicles!;
            const found = simulateVehicles(
                data.tt,
                time,
                bounds,
                limit,
                data.shapes,
            );
            parentPort!.postMessage({
                id: msg.id,
                ok: found.map((v) => ({
                    id: `sim-${v.trip}`,
                    trip: `sim-${v.trip}`,
                    lat: Math.round(v.lat * 1e5) / 1e5,
                    lon: Math.round(v.lon * 1e5) / 1e5,
                    bearing: v.bearing,
                    kind: v.kind,
                    line: data.lines[v.line]?.name ?? null,
                    next: data.names[v.nextStop] ?? null,
                    end: data.names[v.endStop] ?? null,
                    atStop: v.atStop,
                })),
            });
            return;
        }
        const result = reach(data.tt, msg.params);
        if (msg.op === "reach") {
            const stops: unknown[] = [];
            for (let s = 0; s < data.tt.stops; s++) {
                if (result.kind[s] === 0) continue;
                // Alleen haltes waar een toegestaan soort vervoer stopt (geen buslopen
                // als alleen de trein aanstaat).
                if (!(data.tt.stopModes[s] & (msg.params.modes ?? 31)))
                    continue;
                // Vertrekken per dag vanaf deze halte, alleen toegestane soorten vervoer
                let departures = 0;
                for (
                    let k = data.tt.entryOff[s];
                    k < data.tt.entryOff[s + 1];
                    k++
                ) {
                    const p = data.tt.entryPattern[k];
                    if (
                        !(
                            (msg.params.modes ?? 31) &
                            (1 << data.tt.patternKind[p])
                        )
                    )
                        continue;
                    departures +=
                        data.tt.patTripOff[p + 1] - data.tt.patTripOff[p];
                }
                stops.push({
                    id: s,
                    departures,
                    name: data.names[s],
                    lat: data.tt.lat[s],
                    lon: data.tt.lon[s],
                    minutes:
                        Math.round((result.tau[s] - msg.params.time) * 10) / 10,
                    transfers: result.transfers[s],
                    walkMeters: Math.round(result.walkM[s]),
                    byTransit: result.kind[s] === 3,
                });
            }
            (stops as { minutes: number }[]).sort(
                (a, b) => a.minutes - b.minutes,
            );
            parentPort!.postMessage({
                id: msg.id,
                ok: {
                    total: stops.length,
                    truncated: stops.length > MAX_STOPS,
                    stops: stops.slice(0, MAX_STOPS),
                },
            });
        } else {
            const legs = journeyTo(result, Number(msg.target));
            parentPort!.postMessage({
                id: msg.id,
                ok: {
                    legs:
                        legs?.map((leg) =>
                            leg.type === "transit"
                                ? {
                                      ...leg,
                                      // Het echte spoor of de weg, anders rechte stukken
                                      path:
                                          tripRoute(
                                              data.tt,
                                              leg.trip,
                                              data.shapes,
                                              {
                                                  from: leg.boardPos,
                                                  to: leg.alightPos,
                                              },
                                          )?.path ?? null,
                                      lineName:
                                          data.lines[leg.line]?.name ?? "?",
                                      lineKind: data.lines[leg.line]?.kind ?? 3,
                                      from: {
                                          ...leg.from,
                                          name: data.names[leg.from.stop],
                                      },
                                      to: {
                                          ...leg.to,
                                          name: data.names[leg.to.stop],
                                      },
                                  }
                                : {
                                      ...leg,
                                      from: {
                                          ...leg.from,
                                          name:
                                              leg.from.stop === null
                                                  ? null
                                                  : data.names[leg.from.stop],
                                      },
                                      to: {
                                          ...leg.to,
                                          name: data.names[leg.to.stop],
                                      },
                                  },
                        ) ?? null,
                },
            });
        }
    } catch (e) {
        parentPort!.postMessage({
            id: msg.id,
            error: e instanceof Error ? e.message : String(e),
        });
    }
});
