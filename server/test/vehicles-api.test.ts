import assert from "node:assert/strict";
import { cp, mkdtemp } from "node:fs/promises";
import { createServer as createHttp } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import { createServer } from "../src/server.ts";
import { entity } from "./pb-helpers.ts";

const now = Math.floor(Date.now() / 1000);
// Eén vers voertuig en één dat al uren niets meldde
const feed = Buffer.from([
    ...entity("a", 52.37, 4.9, "v1", now),
    ...entity("b", 52.38, 4.91, "oud", now - 3 * 3600),
]);

let feedServer: ReturnType<typeof createHttp>;
let server: Awaited<ReturnType<typeof createServer>>;
let base: string;

before(async () => {
    feedServer = createHttp((_req, res) => res.end(feed));
    await new Promise<void>((r) => feedServer.listen(0, r));
    const dir = await mkdtemp(join(tmpdir(), "jlhs-"));
    await cp(new URL("../examples/", import.meta.url).pathname, dir, {
        recursive: true,
    });
    server = await createServer({
        dataDir: dir,
        vehiclePositionsUrl: `http://127.0.0.1:${(feedServer.address() as AddressInfo).port}/vp.pb`,
    });
    await new Promise<void>((r) => server.http.listen(0, r));
    base = `http://127.0.0.1:${(server.http.address() as AddressInfo).port}`;
});
after(async () => {
    await server.close();
    feedServer.close();
});

const call = async (path: string, token?: string, body?: unknown) => {
    const res = await fetch(base + path, {
        method: body ? "POST" : "GET",
        headers: {
            "Content-Type": "application/json",
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: (await res.json()) as any };
};

test("voertuigen: uit, live en gesimuleerd volgens de lobbykeuze", async () => {
    const made = await call("/api/games", undefined, { name: "Host" });
    const { token } = made.body;
    const code = made.body.game.code;
    const url = `/api/games/${code}/vehicles?bbox=40,0,60,10`;
    assert.equal((await call(url)).status, 401);
    assert.deepEqual((await call(url, token)).body, {
        source: "off",
        vehicles: [],
    });
    const set = (mode: string) =>
        call(`/api/games/${code}/actions`, token, {
            action: { type: "set-vehicles", mode },
        });
    assert.equal((await set("live")).status, 200);
    const live = await call(url, token);
    assert.equal(live.body.source, "live");
    assert.equal(live.body.vehicles.length, 1);
    assert.equal(live.body.vehicles[0].line, "v1");
    // Buiten het kaartgebied
    const far = await call(`/api/games/${code}/vehicles?bbox=0,0,1,1`, token);
    assert.equal(far.body.vehicles.length, 0);
    assert.equal(
        (await call(`/api/games/${code}/vehicles?bbox=1,2`, token)).status,
        400,
    );
    // Zonder geïmporteerde dienstregeling meldt de simulatie dat
    assert.equal((await set("simulated")).status, 200);
    const sim = await call(url, token);
    assert.equal(sim.body.source, "simulated");
    assert.equal(sim.body.error, "no-timetable");
    // Route van een voertuig zonder dienstregeling of met een onbekend id
    assert.equal(
        (await call(`/api/games/${code}/vehicles?trip=sim-1`, token)).status,
        404,
    );
    assert.equal(
        (await call(`/api/games/${code}/vehicles?trip=rommel`, token)).status,
        404,
    );
});
