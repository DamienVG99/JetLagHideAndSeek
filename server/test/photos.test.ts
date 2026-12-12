// Foto-vragen: stellen, beantwoorden met een foto, limieten en opruimen.
import assert from "node:assert/strict";
import { existsSync, readdirSync, utimesSync } from "node:fs";
import { cp, mkdtemp } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import { MAX_PHOTO_BYTES, createServer } from "../src/server.ts";
import { PHOTO_MAX_DAYS } from "../src/store.ts";

let server: Awaited<ReturnType<typeof createServer>>;
let base: string;
let dir: string;

before(async () => {
    dir = await mkdtemp(join(tmpdir(), "jlhs-photo-"));
    await cp(new URL("../examples/", import.meta.url).pathname, dir, {
        recursive: true,
    });
    server = await createServer({ dataDir: dir });
    await new Promise<void>((r) => server.http.listen(0, r));
    base = `http://127.0.0.1:${(server.http.address() as AddressInfo).port}`;
});
after(() => server.close());

const call = async (path: string, token: string, body?: unknown) => {
    const res = await fetch(base + path, {
        method: body ? "POST" : "GET",
        headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
        },
        body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: (await res.json()) as any };
};

const upload = (
    code: string,
    token: string,
    key: number,
    bytes: Uint8Array,
    type = "image/jpeg",
) =>
    fetch(`${base}/api/games/${code}/photos?key=${key}`, {
        method: "POST",
        headers: { "Content-Type": type, Authorization: `Bearer ${token}` },
        body: bytes as BodyInit,
    });

const JPEG = Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
    Buffer.alloc(100, 1),
]);

/** Spel in de zoekfase: Host (verstopt) tegen Bram (zoekt). */
const startGame = async () => {
    const created = await fetch(`${base}/api/games`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Host" }),
    }).then((r) => r.json() as Promise<any>);
    const code: string = created.game.code;
    const host: string = created.token;
    const bram = await fetch(`${base}/api/games/${code}/join`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Bram" }),
    }).then((r) => r.json() as Promise<any>);
    const act = (token: string, action: unknown) =>
        call(`/api/games/${code}/actions`, token, { action });
    await act(host, { type: "create-team", name: "Rood" });
    await act(bram.token, { type: "create-team", name: "Blauw" });
    const game = (await call(`/api/games/${code}`, host)).body.game;
    await act(host, { type: "set-hider-team", teamId: game.teams[0].id });
    await act(host, { type: "set-size", size: "small" });
    await act(host, { type: "set-map", map: { regions: [] } });
    const started = await act(host, { type: "start" });
    assert.equal(started.status, 200, JSON.stringify(started.body));
    // Verstoptijd voorbij
    const stored = server.store.getGame(code)!;
    stored.round!.hidingEndsAt = Date.now() - 1000;
    server.store.saveGame(stored);
    return { code, host, seeker: bram.token, act };
};

test("foto-vraag stellen, beantwoorden met een foto en bekijken", async () => {
    const { code, host, seeker, act } = await startGame();

    const hiderAsk = await act(host, { type: "ask-photo", text: "Een boom" });
    assert.equal(hiderAsk.status, 403);

    const asked = await act(seeker, { type: "ask-photo", text: " Een boom " });
    assert.equal(asked.status, 200, JSON.stringify(asked.body));
    const q = asked.body.game.round.asked[0];
    assert.equal(q.category, "photo");
    assert.equal(q.text, "Een boom");
    assert.equal(asked.body.game.round.pendingKey, q.key);

    // Alleen het verstopteam uploadt
    assert.equal((await upload(code, seeker, q.key, JPEG)).status, 403);
    const ok = await upload(code, host, q.key, JPEG);
    assert.equal(ok.status, 200);
    const after = ((await ok.json()) as any).game.round;
    assert.equal(after.pendingKey, null);
    assert.equal(after.offer.cards.length, 1); // kaarten trekken zoals andere vragen
    const photo = after.asked[0].photo;
    assert.equal(photo.type, "image/jpeg");

    // Beide teams kunnen de foto bekijken, anderen niet
    for (const token of [host, seeker]) {
        const res = await fetch(
            `${base}/api/games/${code}/photos/${photo.id}`,
            {
                headers: { Authorization: `Bearer ${token}` },
            },
        );
        assert.equal(res.status, 200);
        assert.equal(res.headers.get("content-type"), "image/jpeg");
        assert.deepEqual(Buffer.from(await res.arrayBuffer()), JPEG);
    }
    const anonymous = await fetch(
        `${base}/api/games/${code}/photos/${photo.id}`,
    );
    assert.equal(anonymous.status, 401);

    // De vraag staat niet meer open: een tweede upload mag niet
    assert.equal((await upload(code, host, q.key, JPEG)).status, 400);
});

test("limieten op grootte en type", async () => {
    const { code, host, seeker, act } = await startGame();
    const asked = await act(seeker, { type: "ask-photo", text: "Een brug" });
    const key = asked.body.game.round.pendingKey;

    assert.equal(
        (await upload(code, host, key, JPEG, "image/gif")).status,
        415,
    );
    assert.equal(
        (await upload(code, host, key, JPEG, "text/html")).status,
        415,
    );
    // Type klopt niet met de inhoud
    assert.equal(
        (await upload(code, host, key, Buffer.from("<script>"), "image/png"))
            .status,
        400,
    );
    const big = Buffer.concat([JPEG, Buffer.alloc(MAX_PHOTO_BYTES)]);
    assert.equal((await upload(code, host, key, big)).status, 413);
    assert.equal((await upload(code, host, 999, JPEG)).status, 400);
    // Niets bewaard
    assert.equal(existsSync(join(dir, "photos", code)), false);
    // Na al die fouten staat de vraag nog open
    const state = (await call(`/api/games/${code}`, host)).body.game;
    assert.equal(state.round.pendingKey, key);
});

test("foto's verdwijnen na het spel en uiterlijk na een week", async () => {
    // Terug naar de lobby
    const a = await startGame();
    let asked = await a.act(a.seeker, { type: "ask-photo", text: "Een paal" });
    await upload(a.code, a.host, asked.body.game.round.pendingKey, JPEG);
    assert.equal(readdirSync(join(dir, "photos", a.code)).length, 1);
    await a.act(a.host, { type: "back-to-lobby" });
    assert.equal(existsSync(join(dir, "photos", a.code)), false);

    // Spel verwijderd
    const b = await startGame();
    asked = await b.act(b.seeker, { type: "ask-photo", text: "Een bank" });
    await upload(b.code, b.host, asked.body.game.round.pendingKey, JPEG);
    server.store.deleteGame(b.code);
    assert.equal(existsSync(join(dir, "photos", b.code)), false);

    // Na een week, ook als het spel nog loopt
    const c = await startGame();
    asked = await c.act(c.seeker, { type: "ask-photo", text: "Een deur" });
    await upload(c.code, c.host, asked.body.game.round.pendingKey, JPEG);
    const file = join(
        dir,
        "photos",
        c.code,
        readdirSync(join(dir, "photos", c.code))[0],
    );
    server.store.purgeIdle();
    assert.equal(existsSync(file), true);
    const old = new Date(Date.now() - (PHOTO_MAX_DAYS + 1) * 86_400_000);
    utimesSync(file, old, old);
    server.store.purgeIdle();
    assert.equal(existsSync(file), false);
});
