// GTFS-dienstregeling voor de zoneplanner (/planner): feeds ophalen, de
// vertrekken per halte en lijn bewaren en een speelzone ertegen toetsen.
// De feed zelf wordt na de import weggegooid; alleen de samenvatting blijft
// staan in <DATA_DIR>/gtfs/<land>.sqlite.
import { fork } from "node:child_process";
import { createWriteStream } from "node:fs";
import { mkdir, readdir, rename, rm, stat, statfs } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { Worker } from "node:worker_threads";
import { pipeline } from "node:stream/promises";
import { DatabaseSync } from "node:sqlite";

import { GameError } from "./errors.ts";
import { DAYS, type DayType } from "./gtfs-import.ts";
import type { ReachParams } from "./gtfs-route.ts";
import type { Bounds } from "./gtfs-vehicles.ts";

export type Feed = { code: string; url: string };

export type SimulatedVehicle = {
    id: string;
    lat: number;
    lon: number;
    bearing: number | null;
    kind: number;
    line: string | null;
    next: string | null;
    /** Waarmee de route van dit voertuig op te vragen is (`?trip=`), of null. */
    trip: string | null;
    /** Eindhalte van de rit. */
    end: string | null;
    atStop: boolean;
};

export type TripDetail = {
    line: string | null;
    kind: number;
    /** Haltes met aankomst en vertrek (minuten sinds middernacht). */
    stops: { name: string; arr: number; dep: number }[];
    path: [number, number][];
};

const DAY_TIMEZONE = process.env.GTFS_TIMEZONE || "Europe/Amsterdam";
/** Dagsoort en minuten sinds middernacht, in de lokale tijd van de feeds. */
export const localDay = (now: Date) => {
    const parts = Object.fromEntries(
        new Intl.DateTimeFormat("en-GB", {
            timeZone: DAY_TIMEZONE,
            weekday: "short",
            hour: "2-digit",
            minute: "2-digit",
            second: "2-digit",
            hourCycle: "h23",
        })
            .formatToParts(now)
            .map((p) => [p.type, p.value]),
    );
    const day: DayType =
        parts.weekday === "Sun"
            ? "sunday"
            : parts.weekday === "Sat"
              ? "saturday"
              : "weekday";
    const minutes =
        Number(parts.hour) * 60 +
        Number(parts.minute) +
        Number(parts.second) / 60;
    return { day, minutes };
};

/** Standaard: Nederland (OVapi). Meer landen via GTFS_FEEDS="nl=<url> be=<url>". */
export const DEFAULT_FEEDS = "nl=https://gtfs.ovapi.nl/nl/gtfs-nl.zip";

export const parseFeeds = (text: string | undefined): Feed[] => {
    const feeds: Feed[] = [];
    for (const part of (text ?? DEFAULT_FEEDS).split(/\s+/)) {
        const m = part.match(/^([a-z0-9_-]{1,20})=(https?:\/\/\S+)$/i);
        if (m) feeds.push({ code: m[1].toLowerCase(), url: m[2] });
    }
    return feeds;
};

type Job = {
    state: "downloading" | "importing" | "done" | "error";
    phase: string;
    percent?: number;
    error?: string;
    startedAt: number;
};

export type Zone = { type: "Polygon" | "MultiPolygon"; coordinates: any };

type Ring = [number, number][];
const inRing = (lon: number, lat: number, ring: Ring) => {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [xi, yi] = ring[i];
        const [xj, yj] = ring[j];
        if (
            yi > lat !== yj > lat &&
            lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi
        )
            inside = !inside;
    }
    return inside;
};
/** Punt in een polygoon (eerste ring buiten, de rest gaten). */
const inPolygon = (lon: number, lat: number, rings: Ring[]) =>
    inRing(lon, lat, rings[0]) &&
    !rings.slice(1).some((hole) => inRing(lon, lat, hole));

const validZone = (zone: any): Zone => {
    const okPoint = (p: any) =>
        Array.isArray(p) &&
        p.length >= 2 &&
        Number.isFinite(p[0]) &&
        Number.isFinite(p[1]) &&
        Math.abs(p[0]) <= 180 &&
        Math.abs(p[1]) <= 90;
    const okRings = (rings: any) =>
        Array.isArray(rings) &&
        rings.length > 0 &&
        rings.every(
            (r: any) => Array.isArray(r) && r.length >= 4 && r.every(okPoint),
        );
    if (
        zone?.type === "Polygon"
            ? okRings(zone.coordinates)
            : zone?.type === "MultiPolygon"
              ? Array.isArray(zone.coordinates) &&
                zone.coordinates.length > 0 &&
                zone.coordinates.every(okRings)
              : false
    )
        return zone;
    throw new GameError("De zone is geen geldige polygoon");
};

export type AnalyzeInput = {
    zone: unknown;
    day: unknown;
    from: unknown;
    to: unknown;
    /** Toegestane soorten vervoer als bitmasker (bit 0 tram ... bit 4 veer). */
    modes?: unknown;
};

const MAX_STOPS_LISTED = 3000;

export const createGtfs = ({
    dataDir,
    feeds,
    importMemoryMb = 2048,
    routingDays = [...DAYS],
}: {
    dataDir: string;
    feeds: Feed[];
    importMemoryMb?: number;
    /** Voor welke dagsoorten de reisplanner-gegevens bewaard worden (leeg = geen reisplanner). */
    routingDays?: readonly DayType[];
}) => {
    const dir = join(dataDir, "gtfs");
    const jobs = new Map<string, Job>();
    let running: string | null = null;

    const feedOf = (code: string) => {
        const feed = feeds.find((f) => f.code === code);
        if (!feed) throw new GameError("Onbekende feed", 404);
        return feed;
    };
    const dbFile = (code: string) => join(dir, `${code}.sqlite`);
    const routeFile = (code: string, day: DayType) =>
        join(dir, `${code}.sqlite.route-${day}.gz`);
    const sideFile = (code: string, day: DayType, kind: "shapes" | "trips") =>
        join(dir, `${code}.sqlite.route-${day}.${kind}.gz`);
    const shapesFile = (code: string, day: DayType) =>
        sideFile(code, day, "shapes");
    const availableDays = async (code: string) => {
        const days: { day: DayType; bytes: number }[] = [];
        for (const day of DAYS) {
            try {
                days.push({
                    day,
                    bytes: (await stat(routeFile(code, day))).size,
                });
            } catch {
                // niet aanwezig
            }
        }
        return days;
    };

    const openDb = (code: string) => {
        try {
            return new DatabaseSync(dbFile(code), { readOnly: true });
        } catch {
            return null;
        }
    };

    const imported = async (code: string) => {
        const db = openDb(code);
        if (!db) return null;
        try {
            const meta = Object.fromEntries(
                (
                    db.prepare("SELECT key, value FROM meta").all() as {
                        key: string;
                        value: string;
                    }[]
                ).map((r) => [r.key, r.value]),
            );
            return {
                importedAt: Number(meta.importedAt),
                dates: JSON.parse(meta.dates) as Record<DayType, string>,
                stops: Number(meta.stops),
                lines: Number(meta.lines),
                departures: Number(meta.departures),
                bytes: (await stat(dbFile(code))).size,
                routing: await availableDays(code),
            };
        } catch {
            return null;
        } finally {
            db.close();
        }
    };

    /** Oude, half afgemaakte bestanden van een onderbroken import opruimen. */
    const cleanup = async () => {
        try {
            for (const name of await readdir(dir)) {
                if (name.endsWith(".part") || name.endsWith(".tmp"))
                    await rm(join(dir, name), { force: true });
            }
        } catch {
            // map bestaat nog niet
        }
    };

    const status = async () => ({
        busy: running,
        feeds: await Promise.all(
            feeds.map(async (f) => ({
                code: f.code,
                url: f.url,
                imported: await imported(f.code),
                job: jobs.get(f.code) ?? null,
            })),
        ),
    });

    const download = async (feed: Feed, target: string, job: Job) => {
        const res = await fetch(feed.url, { redirect: "follow" });
        if (!res.ok || !res.body)
            throw new Error(`Downloaden mislukt (HTTP ${res.status})`);
        const total = Number(res.headers.get("content-length")) || 0;
        // Genoeg schijfruimte? De zip staat tijdelijk op het volume.
        if (total) {
            const fs = await statfs(dir);
            const free = fs.bavail * fs.bsize;
            if (free < total * 1.3 + 200_000_000)
                throw new Error(
                    `Te weinig schijfruimte: ${Math.round(free / 1e6)} MB vrij, ${Math.round((total * 1.3 + 2e8) / 1e6)} MB nodig`,
                );
        }
        let got = 0;
        let last = 0;
        const body = Readable.fromWeb(res.body as any);
        body.on("data", (chunk) => {
            got += chunk.length;
            if (total && Date.now() - last > 1000) {
                last = Date.now();
                job.percent = Math.round((got / total) * 100);
            }
        });
        await pipeline(body, createWriteStream(target));
    };

    const runImport = async (feed: Feed, job: Job) => {
        const zip = join(dir, `${feed.code}.zip.part`);
        const tmpDb = join(dir, `${feed.code}.sqlite.tmp`);
        try {
            await mkdir(dir, { recursive: true });
            job.state = "downloading";
            job.phase = "download";
            job.percent = 0;
            await download(feed, zip, job);
            job.state = "importing";
            job.percent = 0;
            await new Promise<void>((resolve, reject) => {
                const child = fork(
                    join(import.meta.dirname, "gtfs-import.ts"),
                    [zip, tmpDb, routingDays.join(",")],
                    {
                        execArgv: [`--max-old-space-size=${importMemoryMb}`],
                        // routingDays als derde argument (kommagescheiden)
                        stdio: ["ignore", "pipe", "inherit", "ipc"],
                    },
                );
                let buffer = "";
                let failure = "";
                child.stdout!.on("data", (chunk) => {
                    buffer += chunk;
                    const parts = buffer.split("\n");
                    buffer = parts.pop()!;
                    for (const part of parts) {
                        try {
                            const msg = JSON.parse(part);
                            if (msg.progress) {
                                job.phase = msg.progress.phase;
                                job.percent = msg.progress.percent;
                            }
                            if (msg.error) failure = msg.error;
                        } catch {
                            // geen JSON: negeren
                        }
                    }
                });
                child.on("error", reject);
                child.on("exit", (code, signal) =>
                    code === 0
                        ? resolve()
                        : reject(
                              new Error(
                                  failure ||
                                      (signal === "SIGKILL"
                                          ? "Importproces gestopt (te weinig geheugen?)"
                                          : `Importproces mislukt (${code ?? signal})`),
                              ),
                          ),
                );
            });
            // Reisplanner-bestanden mee verplaatsen; oude vervallen als er geen nieuwe is.
            for (const day of DAYS) {
                try {
                    await rename(
                        `${tmpDb}.route-${day}.gz`,
                        routeFile(feed.code, day),
                    );
                } catch {
                    await rm(routeFile(feed.code, day), { force: true });
                }
                for (const extra of ["shapes", "trips"] as const) {
                    try {
                        await rename(
                            `${tmpDb}.route-${day}.${extra}.gz`,
                            sideFile(feed.code, day, extra),
                        );
                    } catch {
                        await rm(sideFile(feed.code, day, extra), {
                            force: true,
                        });
                    }
                }
            }
            await rename(tmpDb, dbFile(feed.code));
            stopWorker(); // laadt bij de volgende vraag de nieuwe gegevens
            job.state = "done";
            job.phase = "done";
            job.percent = 100;
        } catch (e) {
            job.state = "error";
            job.error = e instanceof Error ? e.message : String(e);
            console.error(`GTFS-import ${feed.code} mislukt:`, job.error);
        } finally {
            await rm(zip, { force: true });
            await rm(tmpDb, { force: true });
            for (const day of DAYS) {
                await rm(`${tmpDb}.route-${day}.gz`, { force: true });
                await rm(`${tmpDb}.route-${day}.shapes.gz`, { force: true });
                await rm(`${tmpDb}.route-${day}.trips.gz`, { force: true });
            }
            running = null;
        }
    };

    /** Start een import op de achtergrond; één tegelijk. */
    const startImport = (code: string) => {
        const feed = feedOf(code);
        if (running) throw new GameError("Er loopt al een GTFS-import", 409);
        running = code;
        const job: Job = {
            state: "downloading",
            phase: "download",
            startedAt: Date.now(),
        };
        jobs.set(code, job);
        void runImport(feed, job);
        return job;
    };

    const remove = async (code: string) => {
        feedOf(code);
        if (running === code)
            throw new GameError("Er loopt een import voor deze feed", 409);
        await rm(dbFile(code), { force: true });
        for (const day of DAYS) {
            await rm(routeFile(code, day), { force: true });
            await rm(shapesFile(code, day), { force: true });
            await rm(sideFile(code, day, "trips"), { force: true });
        }
        stopWorker();
        jobs.delete(code);
    };

    /** Haltes in de zone met hun vertrekken in het gekozen tijdvak. */
    const analyze = (code: string, input: AnalyzeInput) => {
        feedOf(code);
        const zone = validZone(input.zone);
        const day = DAYS.indexOf(input.day as DayType);
        if (day < 0) throw new GameError("Onbekend soort dag");
        const from = Number(input.from);
        const to = Number(input.to);
        if (
            !Number.isInteger(from) ||
            !Number.isInteger(to) ||
            from < 0 ||
            to > 24 ||
            from >= to
        )
            throw new GameError("Ongeldig tijdvak");
        const modeMask = Math.trunc(Number(input.modes ?? 31));
        if (!Number.isFinite(modeMask) || modeMask < 1 || modeMask > 31)
            throw new GameError("Ongeldige waarde voor de reisplanner");
        const db = openDb(code);
        if (!db) throw new GameError("Deze feed is nog niet geïmporteerd", 409);
        try {
            const polygons: Ring[][] =
                zone.type === "Polygon" ? [zone.coordinates] : zone.coordinates;
            let minLat = 90;
            let maxLat = -90;
            let minLon = 180;
            let maxLon = -180;
            for (const rings of polygons)
                for (const [lon, lat] of rings[0]) {
                    minLat = Math.min(minLat, lat);
                    maxLat = Math.max(maxLat, lat);
                    minLon = Math.min(minLon, lon);
                    maxLon = Math.max(maxLon, lon);
                }
            const lineInfo = new Map(
                (
                    db.prepare("SELECT id, name, kind FROM lines").all() as {
                        id: number;
                        name: string;
                        kind: number;
                    }[]
                ).map((l) => [l.id, l]),
            );
            const rows = db
                .prepare(
                    `SELECT s.id, s.name, s.lat, s.lon, l.line, l.counts
                     FROM stops s LEFT JOIN stop_lines l ON l.stop = s.id
                     WHERE s.lat BETWEEN ? AND ? AND s.lon BETWEEN ? AND ?
                     ORDER BY s.id`,
                )
                .all(minLat, maxLat, minLon, maxLon) as {
                id: number;
                name: string;
                lat: number;
                lon: number;
                line: number | null;
                counts: Uint8Array | null;
            }[];

            type StopOut = {
                id: number;
                name: string;
                lat: number;
                lon: number;
                departures: number;
                perHour: number[];
                lines: { name: string; kind: number; departures: number }[];
            };
            const stops = new Map<number, StopOut>();
            const inZone = new Map<number, boolean>();
            for (const row of rows) {
                let ok = inZone.get(row.id);
                if (ok === undefined) {
                    ok = polygons.some((rings) =>
                        inPolygon(row.lon, row.lat, rings),
                    );
                    inZone.set(row.id, ok);
                }
                if (!ok) continue;
                let stop = stops.get(row.id);
                if (!stop) {
                    stop = {
                        id: row.id,
                        name: row.name,
                        lat: row.lat,
                        lon: row.lon,
                        departures: 0,
                        perHour: new Array(24).fill(0),
                        lines: [],
                    };
                    stops.set(row.id, stop);
                }
                if (row.line === null || !row.counts) continue;
                if (!(modeMask & (1 << lineInfo.get(row.line)!.kind))) continue;
                let total = 0;
                for (let h = from; h < to; h++) {
                    const n = row.counts[day * 24 + h];
                    total += n;
                    stop.perHour[h] += n;
                }
                stop.departures += total;
                if (total > 0) {
                    const info = lineInfo.get(row.line)!;
                    stop.lines.push({
                        name: info.name,
                        kind: info.kind,
                        departures: total,
                    });
                }
            }

            const all = [...stops.values()];
            const lineTotals = new Map<
                string,
                {
                    name: string;
                    kind: number;
                    departures: number;
                    stops: number;
                }
            >();
            for (const stop of all) {
                stop.lines.sort((a, b) => b.departures - a.departures);
                for (const l of stop.lines) {
                    const key = `${l.kind}|${l.name}`;
                    const t = lineTotals.get(key) ?? {
                        name: l.name,
                        kind: l.kind,
                        departures: 0,
                        stops: 0,
                    };
                    t.departures += l.departures;
                    t.stops++;
                    lineTotals.set(key, t);
                }
            }
            all.sort((a, b) => b.departures - a.departures);
            return {
                day: DAYS[day],
                from,
                to,
                hours: to - from,
                totals: {
                    stops: all.length,
                    withService: all.filter((s) => s.departures > 0).length,
                    departures: all.reduce((n, s) => n + s.departures, 0),
                },
                truncated: all.length > MAX_STOPS_LISTED,
                stops: all.slice(0, MAX_STOPS_LISTED),
                lines: [...lineTotals.values()].sort(
                    (a, b) => b.departures - a.departures,
                ),
            };
        } finally {
            db.close();
        }
    };

    // ---- Reisplanner: eigen thread, na een tijd ongebruikt weer weg (geheugen) ----
    type Pending = { resolve: (v: any) => void; reject: (e: Error) => void };
    let worker: Worker | null = null;
    let idleTimer: NodeJS.Timeout | null = null;
    let nextId = 1;
    const pending = new Map<number, Pending>();
    const stopWorker = () => {
        if (idleTimer) clearTimeout(idleTimer);
        idleTimer = null;
        const w = worker;
        worker = null;
        for (const p of pending.values())
            p.reject(new GameError("De reisplanner is opnieuw gestart", 503));
        pending.clear();
        void w?.terminate();
    };
    const call = (message: Record<string, unknown>) => {
        if (!worker) {
            worker = new Worker(
                new URL("./gtfs-route-worker.ts", import.meta.url),
            );
            worker.on(
                "message",
                (m: { id: number; ok?: unknown; error?: string }) => {
                    const p = pending.get(m.id);
                    pending.delete(m.id);
                    if (!p) return;
                    if (m.error) p.reject(new Error(m.error));
                    else p.resolve(m.ok);
                },
            );
            worker.on("error", (e) => {
                console.error("GTFS-reisplanner:", e);
                stopWorker();
            });
            worker.unref();
        }
        if (idleTimer) clearTimeout(idleTimer);
        idleTimer = setTimeout(stopWorker, 10 * 60 * 1000);
        idleTimer.unref();
        const id = nextId++;
        return new Promise<any>((resolve, reject) => {
            pending.set(id, { resolve, reject });
            worker!.postMessage({ id, ...message });
        });
    };

    const routeInput = async (code: string, input: Record<string, unknown>) => {
        feedOf(code);
        const day = DAYS.indexOf(input.day as DayType);
        if (day < 0) throw new GameError("Onbekend soort dag");
        const num = (
            v: unknown,
            min: number,
            max: number,
            fallback: number,
        ) => {
            const n =
                v === undefined || v === null || v === ""
                    ? fallback
                    : Number(v);
            if (!Number.isFinite(n) || n < min || n > max)
                throw new GameError("Ongeldige waarde voor de reisplanner");
            return n;
        };
        const params: ReachParams = {
            lat: num(input.lat, -90, 90, NaN),
            lon: num(input.lon, -180, 180, NaN),
            time: num(input.time, 0, 1800, NaN),
            budget: num(input.budget, 1, 360, 60),
            walkKmh: num(input.walkKmh, 1, 15, 5),
            maxWalkM: num(input.maxWalkM, 0, 2000, 500),
            maxTransfers: num(input.maxTransfers, 0, 8, 4),
            modes: Math.trunc(num(input.modes, 1, 31, 31)),
        };
        const file = routeFile(code, DAYS[day]);
        try {
            await stat(file);
        } catch {
            throw new GameError(
                "Voor deze dag is geen reisplanner-gegevens; importeer de dienstregeling opnieuw",
                409,
            );
        }
        return { params, ttFile: file, dbFile: dbFile(code) };
    };
    const reach = async (code: string, input: Record<string, unknown>) => {
        const { params, ttFile, dbFile: db } = await routeInput(code, input);
        return call({ op: "reach", params, ttFile, dbFile: db });
    };
    const route = async (code: string, input: Record<string, unknown>) => {
        const { params, ttFile, dbFile: db } = await routeInput(code, input);
        const target = Number(input.target);
        if (!Number.isInteger(target) || target < 0)
            throw new GameError("Onbekende halte");
        const day = DAYS.indexOf(input.day as DayType);
        return call({
            op: "route",
            params,
            ttFile,
            shapesFile: shapesFile(code, DAYS[day]),
            dbFile: db,
            target,
        });
    };

    /**
     * Gesimuleerde voertuigen volgens de dienstregeling van nu (lokale tijd).
     * Geeft null als er voor deze dag geen reisplanner-gegevens zijn.
     */
    const vehicles = async (
        code: string,
        bounds: Bounds,
        limit: number,
        now = new Date(),
    ) => {
        feedOf(code);
        const { day, minutes } = localDay(now);
        const file = routeFile(code, day);
        try {
            await stat(file);
        } catch {
            return null;
        }
        return call({
            op: "vehicles",
            ttFile: file,
            shapesFile: shapesFile(code, day),
            dbFile: dbFile(code),
            vehicles: { time: minutes, bounds, limit },
        }) as Promise<SimulatedVehicle[]>;
    };
    /** Route van één rit: "sim-<nummer>" (gesimuleerd) of "live:<trip_id>" (live voertuig). */
    const trip = async (code: string, id: string, now = new Date()) => {
        feedOf(code);
        const m = /^sim-(\d{1,9})$/.exec(id);
        const live = id.startsWith("live:") ? id.slice(5, 200) : null;
        if (!m && !live) throw new GameError("Onbekend voertuig", 404);
        const { day } = localDay(now);
        const file = routeFile(code, day);
        try {
            await stat(file);
        } catch {
            return null;
        }
        return call({
            op: "trip",
            ttFile: file,
            shapesFile: shapesFile(code, day),
            tripIdsFile: sideFile(code, day, "trips"),
            dbFile: dbFile(code),
            trip: m ? Number(m[1]) : undefined,
            tripKey: live ?? undefined,
        }) as Promise<TripDetail | null>;
    };
    /**
     * Soort en naam per route_id, om live voertuigen (die alleen een route_id
     * hebben) te kleuren en te benoemen. Null zonder geïmporteerde feed, of als
     * die van vóór deze functie is (opnieuw importeren).
     */
    const routeCache = new Map<
        string,
        { key: number; map: Map<string, { kind: number; name: string }> | null }
    >();
    const routeInfo = async (code: string) => {
        feedOf(code);
        let key = 0;
        try {
            key = (await stat(dbFile(code))).mtimeMs;
        } catch {
            return null;
        }
        const hit = routeCache.get(code);
        if (hit && hit.key === key) return hit.map;
        let map: Map<string, { kind: number; name: string }> | null = null;
        const db = openDb(code);
        if (db) {
            try {
                map = new Map();
                for (const r of db
                    .prepare(
                        "SELECT r.route, l.name, l.kind FROM route_lines r JOIN lines l ON l.id = r.line",
                    )
                    .all() as { route: string; name: string; kind: number }[])
                    map.set(r.route, { kind: r.kind, name: r.name });
            } catch {
                map = null; // oude import zonder route_lines
            } finally {
                db.close();
            }
        }
        routeCache.set(code, { key, map });
        return map;
    };
    /** Eerste feed met reisplanner-gegevens voor vandaag. */
    const simulationFeed = async (now = new Date()) => {
        const { day } = localDay(now);
        for (const f of feeds) {
            try {
                await stat(routeFile(f.code, day));
                return f.code;
            } catch {
                // volgende feed
            }
        }
        return null;
    };

    void cleanup();
    return {
        status,
        startImport,
        remove,
        analyze,
        reach,
        route,
        vehicles,
        trip,
        routeInfo,
        feedCodes: () => feeds.map((f) => f.code),
        simulationFeed,
        stopWorker,
    };
};

export type Gtfs = ReturnType<typeof createGtfs>;
