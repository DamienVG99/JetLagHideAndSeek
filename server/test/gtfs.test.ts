import assert from "node:assert/strict";
import { createServer as createHttp } from "node:http";
import { mkdtemp, readdir, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { crc32, deflateRawSync } from "node:zlib";

import { cp } from "node:fs/promises";

import { createGtfs, parseFeeds } from "../src/gtfs.ts";
import { importFeed, pickDates, routeKind } from "../src/gtfs-import.ts";
import { parseTimetable } from "../src/gtfs-timetable.ts";
import { buildTimetable, journeyTo, reach } from "../src/gtfs-route.ts";
import { createServer } from "../src/server.ts";

// Een piepkleine verzonnen feed: twee lijnen, drie haltes (één zonder dienst).
const FILES: Record<string, string> = {
    "routes.txt":
        "route_id,route_short_name,route_long_name,route_type\n" +
        "R1,1,Lijn een,3\n" +
        'R2,"T 2","Lijn, twee",0\n',
    "calendar.txt":
        "service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\n" +
        "WK,1,1,1,1,1,0,0,20300101,20301231\n" +
        "WE,0,0,0,0,0,1,1,20300101,20301231\n",
    "calendar_dates.txt":
        "service_id,date,exception_type\n" + "WE,20300112,2\n",
    "trips.txt":
        "route_id,service_id,trip_id,shape_id\n" +
        "R1,WK,T1,SH1\nR1,WK,T2,SH1\nR1,WE,T3,\nR2,WK,T4,\n",
    // Omweg via (52.015, 5.000): een rechte lijn zou er ver naast liggen
    "shapes.txt":
        "shape_id,shape_pt_lat,shape_pt_lon,shape_pt_sequence\n" +
        "SH1,52.0100,5.0100,1\nSH1,52.0150,5.0000,2\nSH1,52.0200,5.0200,3\n",
    "stops.txt":
        "stop_id,stop_name,stop_lat,stop_lon,location_type,parent_station\n" +
        "S1,Teststraat,52.0100,5.0100,0,\n" +
        "S2,Voorbeeldplein,52.0200,5.0200,0,\n" +
        "S3,Leeg,52.0300,5.0300,0,\n" +
        "S4,Ver weg,53.5000,6.5000,0,\n",
    "stop_times.txt":
        "trip_id,arrival_time,departure_time,stop_id,stop_sequence,pickup_type\n" +
        "T1,08:00:00,08:00:00,S1,1,0\n" +
        "T1,08:10:00,08:10:00,S2,2,0\n" +
        "T2,08:30:00,08:30:00,S1,1,0\n" +
        "T2,09:10:00,09:10:00,S2,2,1\n" +
        "T3,10:00:00,10:00:00,S1,1,0\n" +
        "T4,25:15:00,25:15:00,S2,1,0\n",
};

/** Minimale zip-schrijver voor de test. */
const makeZip = (files: Record<string, string>) => {
    const parts: Buffer[] = [];
    const central: Buffer[] = [];
    let offset = 0;
    for (const [name, text] of Object.entries(files)) {
        const data = Buffer.from(text);
        const packed = deflateRawSync(data);
        const nameBuf = Buffer.from(name);
        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50, 0);
        local.writeUInt16LE(20, 4);
        local.writeUInt16LE(8, 8);
        local.writeUInt32LE(crc32(data), 14);
        local.writeUInt32LE(packed.length, 18);
        local.writeUInt32LE(data.length, 22);
        local.writeUInt16LE(nameBuf.length, 26);
        parts.push(local, nameBuf, packed);
        const entry = Buffer.alloc(46);
        entry.writeUInt32LE(0x02014b50, 0);
        entry.writeUInt16LE(20, 4);
        entry.writeUInt16LE(20, 6);
        entry.writeUInt16LE(8, 10);
        entry.writeUInt32LE(crc32(data), 16);
        entry.writeUInt32LE(packed.length, 20);
        entry.writeUInt32LE(data.length, 24);
        entry.writeUInt16LE(nameBuf.length, 28);
        entry.writeUInt32LE(offset, 42);
        central.push(entry, nameBuf);
        offset += local.length + nameBuf.length + packed.length;
    }
    const dir = Buffer.concat(central);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(Object.keys(files).length, 8);
    end.writeUInt16LE(Object.keys(files).length, 10);
    end.writeUInt32LE(dir.length, 12);
    end.writeUInt32LE(offset, 16);
    return Buffer.concat([...parts, dir, end]);
};

let dir: string;
let zip: string;
before(async () => {
    dir = await mkdtemp(join(tmpdir(), "jlhs-gtfs-"));
    zip = join(dir, "feed.zip");
    await writeFile(zip, makeZip(FILES));
});

const zone = {
    type: "Polygon" as const,
    coordinates: [
        [
            [5.0, 52.0],
            [5.1, 52.0],
            [5.1, 52.1],
            [5.0, 52.1],
            [5.0, 52.0],
        ],
    ],
};

test("routeKind, pickDates en parseFeeds", () => {
    assert.equal(routeKind(3), 3);
    assert.equal(routeKind(714), 3);
    assert.equal(routeKind(109), 2);
    assert.equal(routeKind(900), 0);
    assert.deepEqual(
        pickDates("20300101", "20301231", new Date("2030-01-05")),
        {
            weekday: "20300108",
            saturday: "20300105",
            sunday: "20300106",
        },
    );
    assert.deepEqual(
        parseFeeds("nl=https://x.test/a.zip be=https://x.test/b"),
        [
            { code: "nl", url: "https://x.test/a.zip" },
            { code: "be", url: "https://x.test/b" },
        ],
    );
    assert.deepEqual(parseFeeds("kapot"), []);
});

test("importFeed telt vertrekken per halte, lijn en dagsoort", async () => {
    const out = join(dir, "nl.sqlite");
    const result = await importFeed(
        zip,
        out,
        () => {},
        new Date("2030-01-05"),
        ["weekday"],
    );
    assert.equal(result.stops, 4);
    assert.equal(result.lines, 2);
    // Doordeweeks 4 (T2 op S2 heeft pickup_type 1), zaterdag 1, zondag 1
    assert.equal(result.departures, 6);
    assert.equal(result.dates.weekday, "20300108");

    const gtfs = createGtfs({
        dataDir: dir,
        feeds: [{ code: "nl", url: "http://x.invalid/" }],
    });
    // De import schreef naar out; verplaats naar de verwachte plek via een tweede import in gtfs/
    const { mkdir, copyFile } = await import("node:fs/promises");
    await mkdir(join(dir, "gtfs"), { recursive: true });
    await copyFile(out, join(dir, "gtfs", "nl.sqlite"));

    // Live voertuigen hebben alleen een route_id: soort en naam komen uit de import
    const routes = (await gtfs.routeInfo("nl"))!;
    assert.deepEqual(routes.get("R1"), { kind: 3, name: "1" });
    assert.deepEqual(routes.get("R2"), { kind: 0, name: "T 2" });
    assert.equal(routes.get("onbekend"), undefined);

    const weekday = gtfs.analyze("nl", {
        zone,
        day: "weekday",
        from: 0,
        to: 24,
    });
    assert.equal(weekday.totals.stops, 3); // "Ver weg" ligt buiten de zone
    assert.equal(weekday.totals.withService, 2);
    const byName = Object.fromEntries(weekday.stops.map((s) => [s.name, s]));
    assert.equal(byName.Teststraat.departures, 2);
    assert.equal(byName.Voorbeeldplein.departures, 2); // T1 + T4 (na middernacht)
    assert.equal(byName.Leeg.departures, 0);
    // Alleen trams (lijn T 2): Teststraat heeft dan geen dienst meer
    const trams = gtfs.analyze("nl", {
        zone,
        day: "weekday",
        from: 0,
        to: 24,
        modes: 1,
    });
    assert.equal(trams.totals.departures, 1);
    assert.deepEqual(
        trams.lines.map((l) => l.name),
        ["T 2"],
    );
    assert.equal(byName.Voorbeeldplein.perHour[1], 1); // 25:15 telt als 01:xx
    assert.deepEqual(
        weekday.lines.map((l) => [l.name, l.departures, l.stops]),
        [
            ["1", 3, 2],
            ["T 2", 1, 1],
        ].sort((a, b) => (b[1] as number) - (a[1] as number)),
    );

    // Tijdvak: alleen 08:00-09:00
    const morning = gtfs.analyze("nl", {
        zone,
        day: "weekday",
        from: 8,
        to: 9,
    });
    assert.equal(morning.totals.departures, 3);
    // Zaterdag: alleen T3 (halte 1); 12 jan is uitgezonderd maar dat is een andere datum
    const saturday = gtfs.analyze("nl", {
        zone,
        day: "saturday",
        from: 0,
        to: 24,
    });
    assert.equal(saturday.totals.departures, 1);

    assert.throws(() =>
        gtfs.analyze("nl", { zone, day: "x", from: 0, to: 24 }),
    );
    assert.throws(() =>
        gtfs.analyze("nl", { zone, day: "sunday", from: 5, to: 5 }),
    );
    assert.throws(() =>
        gtfs.analyze("nl", {
            zone: { type: "Point" },
            day: "sunday",
            from: 0,
            to: 24,
        }),
    );
    assert.throws(() =>
        gtfs.analyze("xx", { zone, day: "sunday", from: 0, to: 24 }),
    );
});

test("lijnvorm: gesimuleerde voertuigen volgen de vorm en de route is op te vragen", async () => {
    const { readFile } = await import("node:fs/promises");
    const { parseShapeFile } = await import("../src/gtfs-shapes.ts");
    const { parseTripIds } = await import("../src/gtfs-timetable.ts");
    const { simulateVehicles, tripRoute } = await import(
        "../src/gtfs-vehicles.ts"
    );
    const tt = buildTimetable(
        parseTimetable(await readFile(join(dir, "nl.sqlite.route-weekday.gz"))),
        [
            { lat: 52.01, lon: 5.01 },
            { lat: 52.02, lon: 5.02 },
            { lat: 52.03, lon: 5.03 },
            { lat: 53.5, lon: 6.5 },
        ],
        [3, 0],
    );
    const shapes = parseShapeFile(
        await readFile(join(dir, "nl.sqlite.route-weekday.shapes.gz")),
    );
    const world = { south: 51, west: 4, north: 53, east: 6 };
    // 08:05 is halverwege T1: met vorm op de omweg, zonder vorm op de rechte lijn
    const [straight] = simulateVehicles(tt, 8 * 60 + 5, world, 10);
    assert.ok(Math.abs(straight.lon - 5.015) < 1e-6);
    const [shaped] = simulateVehicles(tt, 8 * 60 + 5, world, 10, shapes);
    assert.ok(shaped.lon < 5.01, `volgt de omweg (lon ${shaped.lon})`);
    // Route van de rit: haltes met tijden en een lijn langs het hoekpunt
    const route = tripRoute(tt, 0, shapes)!;
    assert.deepEqual(
        route.stops.map((s) => s.stop),
        [0, 1],
    );
    assert.ok(route.path.some(([, lon]) => lon === 5));
    // Een deel van de rit (instappen tot uitstappen) volgt de lijnvorm ook
    const part = tripRoute(tt, 0, shapes, { from: 0, to: 1 })!;
    assert.ok(part.path.some(([, lon]) => lon === 5));
    assert.equal(tripRoute(tt, 0, shapes, { from: 1, to: 1 })!.path.length, 1);
    // trip_id's om live voertuigen te koppelen
    const ids = parseTripIds(
        await readFile(join(dir, "nl.sqlite.route-weekday.trips.gz")),
    );
    assert.ok(ids.has("T1") && ids.has("T2"));
    assert.equal(tripRoute(tt, 99, shapes), null);
});

test("reisplanner: OV en lopen binnen een tijdsbudget", async () => {
    const { readFile } = await import("node:fs/promises");
    const raw = parseTimetable(
        await readFile(join(dir, "nl.sqlite.route-weekday.gz")),
    );
    // T1 en T2 delen patroon en profiel; T4 heeft maar één halte en valt af
    assert.equal(raw.tripProfile.length, 2);
    const tt = buildTimetable(
        raw,
        [
            { lat: 52.01, lon: 5.01 },
            { lat: 52.02, lon: 5.02 },
            { lat: 52.03, lon: 5.03 },
            { lat: 53.5, lon: 6.5 },
        ],
        [3, 0],
    );
    // Haltes 0 en 1 hebben alleen bus (bit 8); de verre halte 3 heeft geen dienst
    assert.equal(tt.stopModes[0] & 8, 8);
    assert.equal(tt.stopModes[3], 0);
    const base = {
        lat: 52.0105, // vlak bij halte 0 (Teststraat)
        lon: 5.0105,
        walkKmh: 3,
        maxWalkM: 500,
        maxTransfers: 3,
    };
    // 07:50 vertrek: lopen naar halte 0, bus van 08:00 naar halte 1 (08:10)
    const early = reach(tt, { ...base, time: 7 * 60 + 50, budget: 30 });
    assert.ok(early.kind[0] === 1);
    assert.equal(early.kind[1], 3);
    assert.equal(early.tau[1], 8 * 60 + 10);
    assert.equal(early.kind[3], 0); // veel te ver
    const legs = journeyTo(early, 1)!;
    assert.deepEqual(
        legs.map((l) => l.type),
        ["walk", "transit"],
    );
    // Alleen tram toegestaan (de lijn is een bus): geen OV, dus halte 1 niet te halen
    const tramOnly = reach(tt, {
        ...base,
        time: 7 * 60 + 50,
        budget: 30,
        modes: 1,
    });
    assert.equal(tramOnly.kind[1], 0);
    // Alleen bus toegestaan: wel
    const busOnly = reach(tt, {
        ...base,
        time: 7 * 60 + 50,
        budget: 30,
        modes: 8,
    });
    assert.equal(busOnly.kind[1], 3);
    // Alleen lopen: halte 1 is te ver weg in 10 minuten
    const walkOnly = reach(tt, { ...base, time: 12 * 60, budget: 10 });
    assert.equal(walkOnly.kind[1], 0);
    assert.equal(walkOnly.kind[0], 1);
    // Meer tijd: halte 1 ook lopend te halen (dan geen OV nodig)
    const longWalk = reach(tt, { ...base, time: 12 * 60, budget: 40 });
    assert.equal(longWalk.kind[1], 1);
    // Rit van 08:30 komt pas om 09:10 aan: niet binnen 30 minuten; met meer tijd
    // wint lopen (31 minuten) het van de bus
    assert.equal(
        reach(tt, { ...base, time: 8 * 60 + 25, budget: 30 }).tau[1],
        Infinity,
    );
    assert.ok(
        reach(tt, { ...base, time: 8 * 60 + 25, budget: 60 }).tau[1] <
            9 * 60 + 10,
    );
});

// ---- Via de server ----

const PASSWORD = "wachtwoord-voor-de-test";
let feedServer: ReturnType<typeof createHttp>;
let server: Awaited<ReturnType<typeof createServer>>;
let base: string;
let serverDir: string;

before(async () => {
    feedServer = createHttp((_req, res) => {
        res.setHeader("Content-Type", "application/zip");
        res.end(makeZip(FILES));
    });
    await new Promise<void>((r) => feedServer.listen(0, "127.0.0.1", r));
    const feedUrl = `http://127.0.0.1:${(feedServer.address() as AddressInfo).port}/feed.zip`;
    serverDir = await mkdtemp(join(tmpdir(), "jlhs-gtfs-srv-"));
    await cp(new URL("../examples/", import.meta.url).pathname, serverDir, {
        recursive: true,
    });
    server = await createServer({
        dataDir: serverDir,
        adminPassword: PASSWORD,
        gtfsFeeds: [{ code: "nl", url: feedUrl }],
    });
    await new Promise<void>((r) => server.http.listen(0, r));
    base = `http://127.0.0.1:${(server.http.address() as AddressInfo).port}`;
});
after(async () => {
    await server.close();
    feedServer.close();
});

const api = (
    path: string,
    init: { method?: string; body?: unknown; password?: string } = {},
) =>
    fetch(base + path, {
        method: init.method ?? (init.body ? "POST" : "GET"),
        headers: {
            "Content-Type": "application/json",
            "X-Forwarded-For": "203.0.113.9",
            "X-Admin-Password": init.password ?? PASSWORD,
        },
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });

test("GTFS-routes: wachtwoord, import, toetsen, verwijderen", async () => {
    assert.equal(
        (await api("/api/admin/gtfs", { password: "fout" })).status,
        401,
    );
    const before = await (await api("/api/admin/gtfs")).json();
    assert.equal(before.feeds[0].code, "nl");
    assert.equal(before.feeds[0].imported, null);

    // Nog niet geïmporteerd
    const early = await api("/api/admin/gtfs/nl/analyze", {
        body: { zone, day: "weekday", from: 0, to: 24 },
    });
    assert.equal(early.status, 409);

    assert.equal(
        (await api("/api/admin/gtfs/nl/import", { method: "POST", body: {} }))
            .status,
        202,
    );
    let state: any;
    for (let i = 0; i < 100; i++) {
        state = (await (await api("/api/admin/gtfs")).json()).feeds[0];
        if (state.job?.state === "done" || state.job?.state === "error") break;
        await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(state.job.state, "done", state.job?.error);
    assert.equal(state.imported.stops, 4);
    // De zip is weggegooid: alleen de database blijft over
    assert.deepEqual((await readdir(join(serverDir, "gtfs"))).sort(), [
        "nl.sqlite",
        "nl.sqlite.route-weekday.gz",
        "nl.sqlite.route-weekday.shapes.gz",
        "nl.sqlite.route-weekday.trips.gz",
    ]);

    const res = await api("/api/admin/gtfs/nl/analyze", {
        body: { zone, day: "weekday", from: 0, to: 24 },
    });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).totals.stops, 3);

    assert.equal(
        (await api("/api/admin/gtfs/nl", { method: "DELETE" })).status,
        200,
    );
    assert.equal(
        (await (await api("/api/admin/gtfs")).json()).feeds[0].imported,
        null,
    );
});
