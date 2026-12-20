import assert from "node:assert/strict";
import { test } from "node:test";

import { addPlayer, applyAction, createGame, GameError } from "../src/game.ts";
import {
    createLiveVehicles,
    parseVehiclePositions,
} from "../src/gtfs-realtime.ts";
import { buildTimetable } from "../src/gtfs-route.ts";
import { parseTimetable, TimetableBuilder } from "../src/gtfs-timetable.ts";
import { simulateVehicles } from "../src/gtfs-vehicles.ts";
import { localDay } from "../src/gtfs.ts";
import { entity, lenField, str } from "./pb-helpers.ts";

test("GTFS-realtime: voertuigposities uit protobuf", () => {
    const feed = Uint8Array.from([
        ...lenField(1, [...str(1, "2.0")]), // header, wordt overgeslagen
        ...entity("a", 52.37, 4.9, "IC 1234"),
        ...entity("b", 51.9, 5.1, "Bus 12"),
        ...lenField(2, [...str(1, "zonder-positie")]),
    ]);
    const found = parseVehiclePositions(feed);
    assert.equal(found.length, 2);
    assert.equal(found[0].id, "veh-a");
    assert.ok(Math.abs(found[0].lat - 52.37) < 1e-4);
    assert.ok(Math.abs(found[0].lon - 4.9) < 1e-4);
    assert.equal(found[0].bearing, 90);
    assert.equal(found[0].timestamp, 1_700_000_000);
    assert.equal(found[0].routeId, "route-9");
    assert.equal(found[0].label, "IC 1234");
    assert.throws(() =>
        parseVehiclePositions(Uint8Array.from([0x12, 0x40, 1])),
    );
});

test("GTFS-realtime: antwoord wordt even onthouden", async () => {
    let calls = 0;
    const body = Uint8Array.from(entity("a", 52, 5, "x"));
    const get = createLiveVehicles({
        url: "https://example.test/vp.pb",
        fetcher: (async () => {
            calls++;
            return new Response(body);
        }) as typeof fetch,
    });
    const [one, two] = await Promise.all([get(), get()]);
    assert.equal(one.length, 1);
    assert.equal(two.length, 1);
    await get();
    assert.equal(calls, 1);
    const failing = createLiveVehicles({
        url: "https://example.test/vp.pb",
        fetcher: (async () =>
            new Response("nee", { status: 500 })) as typeof fetch,
    });
    await assert.rejects(failing());
});

test("simulatie: rit rijdt tussen haltes en staat stil op een halte", () => {
    const b = new TimetableBuilder();
    // Halte 0 -> 1 -> 2: 08:00 vertrek, 08:10 aankomst/08:12 vertrek, 08:30 einde
    b.add(
        [
            { stop: 0, arr: 480, dep: 480, noBoard: false, noAlight: false },
            { stop: 1, arr: 490, dep: 492, noBoard: false, noAlight: false },
            { stop: 2, arr: 510, dep: 510, noBoard: false, noAlight: false },
        ],
        0,
    );
    const tt = buildTimetable(
        parseTimetable(b.serialize()!),
        [
            { lat: 52.0, lon: 5.0 },
            { lat: 52.1, lon: 5.0 },
            { lat: 52.1, lon: 5.2 },
        ],
        [2],
    );
    const world = { south: 51, west: 4, north: 53, east: 6 };
    assert.equal(simulateVehicles(tt, 479, world, 10).length, 0);
    assert.equal(simulateVehicles(tt, 511, world, 10).length, 0);
    const [mid] = simulateVehicles(tt, 485, world, 10);
    assert.equal(mid.kind, 2);
    assert.equal(mid.atStop, false);
    assert.ok(Math.abs(mid.lat - 52.05) < 1e-6);
    assert.equal(mid.nextStop, 1);
    assert.equal(mid.bearing, 0); // naar het noorden
    const [dwell] = simulateVehicles(tt, 491, world, 10);
    assert.equal(dwell.atStop, true);
    assert.equal(dwell.lat, 52.1);
    const [east] = simulateVehicles(tt, 500, world, 10);
    assert.equal(east.bearing, 90);
    // Buiten het kaartgebied of boven de limiet
    assert.equal(
        simulateVehicles(tt, 485, { ...world, south: 52.5, north: 53 }, 10)
            .length,
        0,
    );
    assert.equal(simulateVehicles(tt, 485, world, 0).length, 0);
});

test("dagsoort en tijd in de lokale tijd van de feeds", () => {
    // zaterdag 19 dec 2026, 15:30 UTC = 16:30 in Amsterdam
    const sat = localDay(new Date("2026-12-19T15:30:30Z"));
    assert.equal(sat.day, "saturday");
    assert.equal(sat.minutes, 16 * 60 + 30.5);
    assert.equal(localDay(new Date("2026-12-20T12:00:00Z")).day, "sunday");
    assert.equal(localDay(new Date("2026-12-21T12:00:00Z")).day, "weekday");
    // Zaterdag 23:30 UTC is al zondag 00:30 lokaal
    assert.equal(localDay(new Date("2026-12-19T23:30:00Z")).day, "sunday");
});

test("lobby: spelleider kiest de voertuigbron, alleen in de lobby", () => {
    let { game, player: host } = createGame("Host");
    assert.equal(game.options.vehicles, "off");
    const a = addPlayer(game, "Anna");
    game = a.game;
    assert.throws(
        () =>
            applyAction(game, a.player.id, {
                type: "set-vehicles",
                mode: "live",
            }),
        (e: unknown) => e instanceof GameError,
    );
    assert.throws(() =>
        applyAction(game, host.id, {
            type: "set-vehicles",
            mode: "nonsense",
        } as any),
    );
    game = applyAction(game, host.id, {
        type: "set-vehicles",
        mode: "simulated",
    });
    assert.equal(game.options.vehicles, "simulated");
    game = applyAction(game, host.id, { type: "set-vehicles", mode: "live" });
    assert.equal(game.options.vehicles, "live");
});

test("GTFS-realtime: bij een 429 oude gegevens tonen en een tijd niet opnieuw vragen", async () => {
    let calls = 0;
    let status = 200;
    const body = Uint8Array.from(entity("a", 52, 5, "x"));
    const get = createLiveVehicles({
        url: "https://example.test/vp.pb",
        ttlMs: 0,
        backoffMs: 60_000,
        fetcher: (async () => {
            calls++;
            return status === 200
                ? new Response(body, { headers: { etag: '"1"' } })
                : new Response("te veel", { status });
        }) as typeof fetch,
    });
    assert.equal((await get()).length, 1);
    status = 429;
    // Fout, maar de laatste goede gegevens blijven beschikbaar
    assert.equal((await get()).length, 1);
    assert.equal(calls, 2);
    // Nu geblokkeerd: geen nieuw verzoek
    assert.equal((await get()).length, 1);
    assert.equal(calls, 2);
    // Zonder eerdere gegevens is het een fout
    const fresh = createLiveVehicles({
        url: "https://example.test/vp.pb",
        fetcher: (async () =>
            new Response("", { status: 429 })) as typeof fetch,
    });
    await assert.rejects(fresh());
    await assert.rejects(fresh());
});

test("GTFS-realtime: 304 betekent dezelfde gegevens", async () => {
    let etagSeen: string | null = null;
    let first = true;
    const body = Uint8Array.from(entity("a", 52, 5, "x"));
    const get = createLiveVehicles({
        url: "https://example.test/vp.pb",
        ttlMs: 0,
        fetcher: (async (_url: string, init?: RequestInit) => {
            if (first) {
                first = false;
                return new Response(body, { headers: { etag: '"v1"' } });
            }
            etagSeen = new Headers(init?.headers).get("if-none-match");
            return new Response(null, { status: 304 });
        }) as unknown as typeof fetch,
    });
    await get();
    assert.equal((await get()).length, 1);
    assert.equal(etagSeen, '"v1"');
});
