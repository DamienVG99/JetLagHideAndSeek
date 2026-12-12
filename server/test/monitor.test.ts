import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";

import { checkOverpass, createAlerter } from "../src/monitor.ts";

const listen = async (handler: Parameters<typeof createServer>[1]) => {
    const http = createServer(handler);
    await new Promise<void>((r) => http.listen(0, r));
    return {
        url: `http://127.0.0.1:${(http.address() as AddressInfo).port}`,
        close: () => new Promise<void>((r) => http.close(() => r())),
    };
};

test("Overpass: status en updatetijd worden gelezen", async () => {
    const s = await listen((req, res) => {
        res.end(
            req.url === "/api/timestamp"
                ? "2026-01-02T03:04:05Z\n"
                : "Rate limit: 0\n",
        );
    });
    const result = await checkOverpass(s.url + "/");
    await s.close();
    assert.equal(result.ok, true);
    assert.equal(result.dataTimestamp, "2026-01-02T03:04:05.000Z");
    assert.match(result.status!, /Rate limit/);
});

test("Overpass: onbereikbaar of fout geeft ok=false met reden", async () => {
    const s = await listen((_req, res) => {
        res.statusCode = 503;
        res.end("nee");
    });
    const down = await checkOverpass(s.url);
    await s.close();
    assert.equal(down.ok, false);
    assert.match(down.error!, /503/);
    assert.equal((await checkOverpass(undefined)).configured, false);
});

test("Meldingen worden gebundeld in één webhook-bericht", async () => {
    const bodies: string[] = [];
    const s = await listen((req, res) => {
        let text = "";
        req.on("data", (c) => (text += c));
        req.on("end", () => {
            bodies.push(text);
            res.end("ok");
        });
    });
    const alerter = createAlerter(s.url, { intervalMs: 20 });
    alerter.notify("fout één");
    alerter.notify("fout twee");
    await new Promise((r) => setTimeout(r, 100));
    alerter.stop();
    await s.close();
    assert.equal(bodies.length, 1);
    assert.match(bodies[0], /2 nieuwe fout/);
    assert.match(bodies[0], /fout twee/);
});
