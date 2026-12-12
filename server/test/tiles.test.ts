import assert from "node:assert/strict";
import { cp, mkdtemp, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import { createServer } from "../src/server.ts";
import { parseRange } from "../src/tiles.ts";

let server: Awaited<ReturnType<typeof createServer>>;
let base: string;
let dir: string;

before(async () => {
    dir = await mkdtemp(join(tmpdir(), "jlhs-tiles-"));
    await cp(new URL("../examples/", import.meta.url).pathname, dir, {
        recursive: true,
    });
    server = await createServer({ dataDir: dir });
    await new Promise<void>((r) => server.http.listen(0, r));
    base = `http://127.0.0.1:${(server.http.address() as AddressInfo).port}`;
});
after(() => server.close());

test("zonder kaartbestand: 404", async () => {
    const res = await fetch(`${base}/api/tiles/map.pmtiles`);
    assert.equal(res.status, 404);
});

test("kaartbestand: volledig, met Range en HEAD", async () => {
    await writeFile(join(dir, "map.pmtiles"), "0123456789");
    const url = `${base}/api/tiles/map.pmtiles`;

    const full = await fetch(url);
    assert.equal(full.status, 200);
    assert.equal(await full.text(), "0123456789");

    const part = await fetch(url, { headers: { Range: "bytes=2-4" } });
    assert.equal(part.status, 206);
    assert.equal(part.headers.get("content-range"), "bytes 2-4/10");
    assert.equal(await part.text(), "234");

    const head = await fetch(url, { method: "HEAD" });
    assert.equal(head.headers.get("content-length"), "10");

    const bad = await fetch(url, { headers: { Range: "bytes=50-60" } });
    assert.equal(bad.status, 416);
});

test("parseRange", () => {
    assert.deepEqual(parseRange("bytes=0-", 10), { start: 0, end: 9 });
    assert.deepEqual(parseRange("bytes=-3", 10), { start: 7, end: 9 });
    assert.deepEqual(parseRange("bytes=5-99", 10), { start: 5, end: 9 });
    assert.equal(parseRange("bytes=9-2", 10), null);
    assert.equal(parseRange("rommel", 10), null);
});
