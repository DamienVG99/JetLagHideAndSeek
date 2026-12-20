// GTFS-import: leest een feed-zip en bewaart per halte alleen hoeveel
// vertrekken elke lijn heeft per uur, voor een doordeweekse dag, een zaterdag
// en een zondag. Dat is een paar tientallen MB in plaats van de hele feed.
// Draait als apart proces (zie gtfs.ts), zodat het spel er geen last van heeft.
//
// Gebruik: node src/gtfs-import.ts <zip> <uitvoer.sqlite>
import { rm, writeFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";

import { csvRows, parseCsvLine, readZipEntries, zipLines } from "./gtfs-zip.ts";
import { buildShapeFile, type Line, simplify } from "./gtfs-shapes.ts";
import { type RouteStop, TimetableBuilder } from "./gtfs-timetable.ts";

export const DAYS = ["weekday", "saturday", "sunday"] as const;
export type DayType = (typeof DAYS)[number];

export type ImportProgress = { phase: string; percent?: number };
export type ImportResult = {
    stops: number;
    lines: number;
    departures: number;
    dates: Record<DayType, string>;
};

/** Vereenvoudigt route_type (ook de uitgebreide codes) tot 0 tram, 1 metro, 2 trein, 3 bus, 4 veer. */
export const routeKind = (type: number): number => {
    if (type >= 0 && type <= 4) return type;
    if (type >= 100 && type < 200) return 2;
    if (type >= 400 && type < 500) return 1;
    if (type >= 700 && type < 800) return 3;
    if (type >= 800 && type < 900) return 3;
    if (type >= 900 && type < 1000) return 0;
    if (type >= 1000 && type < 1100) return 4;
    if (type >= 1200 && type < 1300) return 4;
    return 3;
};

/** "25:15:00" naar minuten sinds middernacht; -1 als er geen tijd staat. */
const parseMinutes = (text: string | undefined) => {
    if (!text) return -1;
    const h = Number.parseInt(text, 10);
    const m = Number.parseInt(text.slice(text.indexOf(":") + 1), 10);
    return Number.isFinite(h) && Number.isFinite(m) ? h * 60 + m : -1;
};

const ymd = (d: Date) =>
    `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, "0")}${String(d.getUTCDate()).padStart(2, "0")}`;
const parseYmd = (s: string) =>
    new Date(
        Date.UTC(
            Number(s.slice(0, 4)),
            Number(s.slice(4, 6)) - 1,
            Number(s.slice(6, 8)),
        ),
    );

/** Eerste dinsdag, zaterdag en zondag vanaf vandaag (of de start van de feed) binnen de feed. */
export const pickDates = (
    start: string,
    end: string,
    today = new Date(),
): Record<DayType, string> => {
    let from = parseYmd(ymd(today));
    if (ymd(from) < start) from = parseYmd(start);
    if (ymd(from) > end) from = parseYmd(start);
    const find = (weekday: number) => {
        const d = new Date(from);
        while (d.getUTCDay() !== weekday) d.setUTCDate(d.getUTCDate() + 1);
        if (ymd(d) > end) {
            // Past niet meer in de feed: neem de eerste dag van dat soort vanaf het begin.
            const s = parseYmd(start);
            while (s.getUTCDay() !== weekday) s.setUTCDate(s.getUTCDate() + 1);
            return ymd(s);
        }
        return ymd(d);
    };
    return { weekday: find(2), saturday: find(6), sunday: find(0) };
};

/** Hoeveel meter een lijnvorm bij het vereenvoudigen mag afwijken. */
const SHAPE_TOLERANCE_M = 10;

export const importFeed = async (
    zipFile: string,
    outFile: string,
    onProgress: (p: ImportProgress) => void = () => {},
    today = new Date(),
    /** Voor welke dagsoorten ook de reisplanner-gegevens bewaard worden. */
    routingDays: readonly DayType[] = [],
): Promise<ImportResult> => {
    const entries = await readZipEntries(zipFile);
    const need = (name: string) => {
        const entry = entries.get(name);
        if (!entry) throw new Error(`${name} ontbreekt in de feed`);
        return entry;
    };
    const lines = (name: string, onBytes?: (r: number, t: number) => void) =>
        zipLines(zipFile, need(name), onBytes);

    // 1. Lijnen (routes)
    onProgress({ phase: "routes" });
    const lineIndex = new Map<string, number>();
    const lineList: { name: string; kind: number }[] = [];
    const routeLine = new Map<string, number>();
    for await (const r of csvRows(lines("routes.txt"), [
        "route_id",
        "route_short_name",
        "route_long_name",
        "route_type",
    ])) {
        const kind = routeKind(Number(r.route_type) || 0);
        const name = (r.route_short_name || r.route_long_name || r.route_id)
            .trim()
            .slice(0, 60);
        const key = `${kind}|${name}`;
        let idx = lineIndex.get(key);
        if (idx === undefined) {
            idx = lineList.length;
            lineIndex.set(key, idx);
            lineList.push({ name, kind });
        }
        routeLine.set(r.route_id, idx);
    }

    // 2. Welke diensten rijden op de gekozen dagen
    onProgress({ phase: "calendar" });
    type Cal = { start: string; end: string; days: boolean[] };
    const calendar = new Map<string, Cal>();
    let min = "99999999";
    let max = "00000000";
    if (entries.has("calendar.txt")) {
        for await (const r of csvRows(lines("calendar.txt"), [
            "service_id",
            "monday",
            "tuesday",
            "wednesday",
            "thursday",
            "friday",
            "saturday",
            "sunday",
            "start_date",
            "end_date",
        ])) {
            // getUTCDay: 0 = zondag
            const days = [
                r.sunday,
                r.monday,
                r.tuesday,
                r.wednesday,
                r.thursday,
                r.friday,
                r.saturday,
            ].map((v) => v === "1");
            calendar.set(r.service_id, {
                start: r.start_date,
                end: r.end_date,
                days,
            });
            if (r.start_date < min) min = r.start_date;
            if (r.end_date > max) max = r.end_date;
        }
    }
    const exceptions: { service: string; date: string; add: boolean }[] = [];
    if (entries.has("calendar_dates.txt")) {
        for await (const r of csvRows(lines("calendar_dates.txt"), [
            "service_id",
            "date",
            "exception_type",
        ])) {
            exceptions.push({
                service: r.service_id,
                date: r.date,
                add: r.exception_type === "1",
            });
            if (r.date < min) min = r.date;
            if (r.date > max) max = r.date;
        }
    }
    if (entries.has("feed_info.txt")) {
        for await (const r of csvRows(lines("feed_info.txt"), [
            "feed_start_date",
            "feed_end_date",
        ])) {
            if (r.feed_start_date) min = r.feed_start_date;
            if (r.feed_end_date) max = r.feed_end_date;
        }
    }
    if (min > max) throw new Error("Geen datums in de feed gevonden");
    const dates = pickDates(min, max, today);
    // bit 0 = doordeweeks, 1 = zaterdag, 2 = zondag
    const serviceMask = new Map<string, number>();
    const addMask = (service: string, bit: number) =>
        serviceMask.set(service, (serviceMask.get(service) ?? 0) | (1 << bit));
    const removeMask = (service: string, bit: number) =>
        serviceMask.set(service, (serviceMask.get(service) ?? 0) & ~(1 << bit));
    DAYS.forEach((day, bit) => {
        const date = dates[day];
        const weekday = parseYmd(date).getUTCDay();
        for (const [service, cal] of calendar) {
            if (cal.start <= date && date <= cal.end && cal.days[weekday])
                addMask(service, bit);
        }
        for (const e of exceptions) {
            if (e.date !== date) continue;
            if (e.add) addMask(e.service, bit);
            else removeMask(e.service, bit);
        }
    });

    // 3. Ritten: alleen die op een van de gekozen dagen rijden
    onProgress({ phase: "trips" });
    const trips = new Map<string, number>();
    // Vorm per rit (alleen nodig voor de reisplanner), als nummer
    const shapeIds = new Map<string, number>();
    const tripShape = new Map<string, number>();
    for await (const r of csvRows(lines("trips.txt"), [
        "trip_id",
        "route_id",
        "service_id",
        "shape_id",
    ])) {
        const mask = serviceMask.get(r.service_id) ?? 0;
        const line = routeLine.get(r.route_id);
        if (!mask || line === undefined) continue;
        trips.set(r.trip_id, mask | (line << 3));
        if (r.shape_id && entries.has("shapes.txt")) {
            let sid = shapeIds.get(r.shape_id);
            if (sid === undefined) {
                sid = shapeIds.size;
                shapeIds.set(r.shape_id, sid);
            }
            tripShape.set(r.trip_id, sid);
        }
    }

    // 4. Haltes, gegroepeerd per station (parent_station) als dat er is
    onProgress({ phase: "stops" });
    type Raw = {
        id: string;
        name: string;
        lat: number;
        lon: number;
        parent: string;
        type: string;
    };
    const rawStops = new Map<string, Raw>();
    for await (const r of csvRows(lines("stops.txt"), [
        "stop_id",
        "stop_name",
        "stop_lat",
        "stop_lon",
        "location_type",
        "parent_station",
    ])) {
        rawStops.set(r.stop_id, {
            id: r.stop_id,
            name: r.stop_name,
            lat: Number(r.stop_lat),
            lon: Number(r.stop_lon),
            parent: r.parent_station,
            type: r.location_type,
        });
    }
    type Group = {
        name: string;
        lat: number;
        lon: number;
        children: number;
        counts: Map<number, Uint8Array>;
    };
    const groups: Group[] = [];
    const groupOf = new Map<string, number>();
    const groupByKey = new Map<string, number>();
    for (const s of rawStops.values()) {
        // Alleen echte haltes (0 of leeg); stations zijn alleen de bundel.
        if (s.type !== "" && s.type !== "0") continue;
        if (!Number.isFinite(s.lat) || !Number.isFinite(s.lon)) continue;
        const parent = s.parent ? rawStops.get(s.parent) : undefined;
        const key = parent ? parent.id : s.id;
        let idx = groupByKey.get(key);
        if (idx === undefined) {
            const source = parent && Number.isFinite(parent.lat) ? parent : s;
            idx = groups.length;
            groupByKey.set(key, idx);
            groups.push({
                name: source.name,
                lat: source.lat,
                lon: source.lon,
                children: 0,
                counts: new Map(),
            });
        }
        groups[idx].children++;
        groupOf.set(s.id, idx);
    }
    rawStops.clear();

    // 5. Vertrektijden: het zware werk, regel voor regel
    onProgress({ phase: "stop_times", percent: 0 });
    let departures = 0;
    let lastReport = 0;
    let header: number[] | null = null;
    // Reisplanner: de rit die nu gelezen wordt (stop_times staat per rit bij elkaar).
    const routeBits = routingDays
        .map((d) => DAYS.indexOf(d))
        .filter((b) => b >= 0);
    const builders = new Map<number, TimetableBuilder>(
        routeBits.map((bit) => [bit, new TimetableBuilder()]),
    );
    const flushedIds = new Set<string>();
    let currentId = "";
    let currentTrip = 0;
    let current: (RouteStop & { seq: number })[] = [];
    const flushTrip = () => {
        if (current.length) {
            flushedIds.add(currentId);
            current.sort((x, y) => x.seq - y.seq);
            // Tijden mogen niet teruglopen.
            let t = 0;
            for (const stop of current) {
                stop.arr = Math.max(stop.arr, t);
                stop.dep = Math.max(stop.dep, stop.arr);
                t = stop.dep;
            }
            for (const [bit, builder] of builders) {
                if (currentTrip & (1 << bit))
                    builder.add(
                        current,
                        currentTrip >> 3,
                        tripShape.get(currentId) ?? -1,
                        currentId,
                    );
            }
        }
        current = [];
    };
    for await (const line of lines("stop_times.txt", (read, total) => {
        const now = Date.now();
        if (now - lastReport > 1000) {
            lastReport = now;
            onProgress({
                phase: "stop_times",
                percent: Math.round((read / Math.max(total, 1)) * 100),
            });
        }
    })) {
        if (!line) continue;
        if (!header) {
            const names = parseCsvLine(line.replace(/^﻿/, "")).map((h) =>
                h.trim(),
            );
            header = [
                "trip_id",
                "departure_time",
                "arrival_time",
                "stop_id",
                "pickup_type",
                "stop_sequence",
                "drop_off_type",
            ].map((c) => names.indexOf(c));
            if (
                header[0] < 0 ||
                header[3] < 0 ||
                (header[1] < 0 && header[2] < 0)
            )
                throw new Error("stop_times.txt mist kolommen");
            continue;
        }
        const f = parseCsvLine(line);
        const trip = trips.get(f[header[0]]);
        if (trip === undefined) continue;
        const group = groupOf.get(f[header[3]]);
        if (group === undefined) continue;
        if (builders.size) {
            if (f[header[0]] !== currentId) {
                flushTrip();
                if (flushedIds.has(f[header[0]]))
                    throw new Error(
                        "stop_times.txt is niet gesorteerd op rit; reisplanner niet te bouwen",
                    );
                currentId = f[header[0]];
                currentTrip = trip;
            }
            const arr = parseMinutes(f[header[2] >= 0 ? header[2] : header[1]]);
            const dep = parseMinutes(f[header[1] >= 0 ? header[1] : header[2]]);
            const a = arr >= 0 ? arr : dep;
            const d = dep >= 0 ? dep : arr;
            if (a >= 0) {
                current.push({
                    seq: Number(f[header[5]]) || current.length,
                    stop: group,
                    arr: a,
                    dep: Math.max(a, d),
                    noBoard: header[4] >= 0 && f[header[4]] === "1",
                    noAlight: header[6] >= 0 && f[header[6]] === "1",
                });
            }
        }
        if (header[4] >= 0 && f[header[4]] === "1") continue;
        const time =
            (header[1] >= 0 ? f[header[1]] : "") ||
            (header[2] >= 0 ? f[header[2]] : "");
        const hour = Number.parseInt(time, 10);
        if (!Number.isFinite(hour)) continue;
        // Tijden na middernacht (24:30) horen bij dezelfde dag; tel ze bij het uur erna.
        const h = hour % 24;
        const lineIdx = trip >> 3;
        let counts = groups[group].counts.get(lineIdx);
        if (!counts) {
            counts = new Uint8Array(DAYS.length * 24);
            groups[group].counts.set(lineIdx, counts);
        }
        for (let bit = 0; bit < DAYS.length; bit++) {
            if (trip & (1 << bit)) {
                const i = bit * 24 + h;
                if (counts[i] < 255) counts[i]++;
                departures++;
            }
        }
    }

    flushTrip();

    // 5b. Lijnvormen van de patronen die we nodig hebben
    const shapes = new Map<number, Line>();
    if (builders.size && tripShape.size) {
        onProgress({ phase: "shapes" });
        const wanted = new Set<number>();
        for (const builder of builders.values())
            for (const p of builder.patternShapes())
                if (p.shape >= 0) wanted.add(p.shape);
        let id = "";
        let pts: { seq: number; lat: number; lon: number }[] = [];
        const done = new Set<string>();
        const flushShape = () => {
            const sid = shapeIds.get(id);
            if (sid !== undefined && wanted.has(sid) && pts.length >= 2) {
                pts.sort((a, b) => a.seq - b.seq);
                const flat = new Float64Array(pts.length * 2);
                pts.forEach((p, i) => {
                    flat[2 * i] = p.lat;
                    flat[2 * i + 1] = p.lon;
                });
                shapes.set(sid, simplify(flat, SHAPE_TOLERANCE_M));
            }
            pts = [];
        };
        for await (const r of csvRows(lines("shapes.txt"), [
            "shape_id",
            "shape_pt_lat",
            "shape_pt_lon",
            "shape_pt_sequence",
        ])) {
            if (r.shape_id !== id) {
                flushShape();
                if (id) done.add(id);
                id = r.shape_id;
                // Een vorm die later nog eens opduikt (ongesorteerd bestand) negeren we
                if (done.has(id)) continue;
            }
            const sid = shapeIds.get(id);
            if (sid === undefined || !wanted.has(sid) || done.has(id)) continue;
            const lat = Number(r.shape_pt_lat);
            const lon = Number(r.shape_pt_lon);
            if (Number.isFinite(lat) && Number.isFinite(lon))
                pts.push({
                    seq: Number(r.shape_pt_sequence) || pts.length,
                    lat,
                    lon,
                });
        }
        flushShape();
    }
    // 6. Opslaan
    onProgress({ phase: "save" });
    for (const [bit, builder] of builders) {
        const data = builder.serialize();
        if (data) await writeFile(`${outFile}.route-${DAYS[bit]}.gz`, data);
        const tripIdData = builder.serializeTripIds();
        if (tripIdData)
            await writeFile(
                `${outFile}.route-${DAYS[bit]}.trips.gz`,
                tripIdData,
            );
        const shapeData = shapes.size
            ? buildShapeFile(builder.patternShapes(), shapes, groups)
            : null;
        if (shapeData)
            await writeFile(
                `${outFile}.route-${DAYS[bit]}.shapes.gz`,
                shapeData,
            );
    }
    await rm(outFile, { force: true });
    const db = new DatabaseSync(outFile);
    try {
        db.exec(`
            PRAGMA journal_mode = OFF;
            CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
            CREATE TABLE lines (id INTEGER PRIMARY KEY, name TEXT NOT NULL, kind INTEGER NOT NULL);
            CREATE TABLE stops (id INTEGER PRIMARY KEY, name TEXT NOT NULL, lat REAL NOT NULL, lon REAL NOT NULL);
            CREATE TABLE stop_lines (stop INTEGER NOT NULL, line INTEGER NOT NULL, counts BLOB NOT NULL);
            CREATE TABLE route_lines (route TEXT PRIMARY KEY, line INTEGER NOT NULL);
            BEGIN;
        `);
        const addLine = db.prepare(
            "INSERT INTO lines (id, name, kind) VALUES (?, ?, ?)",
        );
        lineList.forEach((l, i) => addLine.run(i, l.name, l.kind));
        const addRoute = db.prepare(
            "INSERT INTO route_lines (route, line) VALUES (?, ?)",
        );
        for (const [route, line] of routeLine) addRoute.run(route, line);
        const addStop = db.prepare(
            "INSERT INTO stops (id, name, lat, lon) VALUES (?, ?, ?, ?)",
        );
        const addCounts = db.prepare(
            "INSERT INTO stop_lines (stop, line, counts) VALUES (?, ?, ?)",
        );
        groups.forEach((g, i) => {
            addStop.run(i, g.name, g.lat, g.lon);
            for (const [line, counts] of g.counts)
                addCounts.run(i, line, counts);
        });
        db.exec(`
            CREATE INDEX stops_lat ON stops (lat);
            CREATE INDEX stop_lines_stop ON stop_lines (stop);
        `);
        const meta = db.prepare("INSERT INTO meta (key, value) VALUES (?, ?)");
        meta.run("importedAt", String(Date.now()));
        meta.run("dates", JSON.stringify(dates));
        meta.run("stops", String(groups.length));
        meta.run("lines", String(lineList.length));
        meta.run("departures", String(departures));
        db.exec("COMMIT");
    } finally {
        db.close();
    }
    return {
        stops: groups.length,
        lines: lineList.length,
        departures,
        dates,
    };
};

// Als losse opdracht: voortgang als JSON-regels op stdout.
if (process.argv[1] && import.meta.filename === process.argv[1]) {
    const [zip, out, days] = process.argv.slice(2);
    const routingDays = (days ?? "")
        .split(",")
        .filter((d): d is DayType => (DAYS as readonly string[]).includes(d));
    try {
        const result = await importFeed(
            zip,
            out,
            (p) => console.log(JSON.stringify({ progress: p })),
            new Date(),
            routingDays,
        );
        console.log(JSON.stringify({ done: result }));
    } catch (e) {
        console.log(
            JSON.stringify({
                error: e instanceof Error ? e.message : String(e),
            }),
        );
        process.exit(1);
    }
}
