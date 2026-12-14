// GTFS-dienstregeling voor de zoneplanner (/planner): feeds ophalen, de
// vertrekken per halte en lijn bewaren en een speelzone ertegen toetsen.
// De feed zelf wordt na de import weggegooid; alleen de samenvatting blijft
// staan in <DATA_DIR>/gtfs/<land>.sqlite.
import { fork } from "node:child_process";
import { createWriteStream } from "node:fs";
import { mkdir, readdir, rename, rm, stat, statfs } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { DatabaseSync } from "node:sqlite";

import { GameError } from "./errors.ts";
import { DAYS, type DayType } from "./gtfs-import.ts";

export type Feed = { code: string; url: string };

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
};

const MAX_STOPS_LISTED = 3000;

export const createGtfs = ({
    dataDir,
    feeds,
    importMemoryMb = 2048,
}: {
    dataDir: string;
    feeds: Feed[];
    importMemoryMb?: number;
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
                    [zip, tmpDb],
                    {
                        execArgv: [`--max-old-space-size=${importMemoryMb}`],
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
            await rename(tmpDb, dbFile(feed.code));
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

    void cleanup();
    return { status, startImport, remove, analyze };
};

export type Gtfs = ReturnType<typeof createGtfs>;
