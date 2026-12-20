import assert from "node:assert/strict";
import { cp, mkdtemp } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import { createServer } from "../src/server.ts";
import { Store } from "../src/store.ts";

const PASSWORD = "geheim-voor-de-test";
let server: Awaited<ReturnType<typeof createServer>>;
let store: Store;
let base: string;

before(async () => {
    const dir = await mkdtemp(join(tmpdir(), "jlhs-feedback-"));
    await cp(new URL("../examples/", import.meta.url).pathname, dir, {
        recursive: true,
    });
    server = await createServer({ dataDir: dir, adminPassword: PASSWORD });
    await new Promise<void>((r) => server.http.listen(0, r));
    base = `http://127.0.0.1:${(server.http.address() as AddressInfo).port}`;
    store = new Store(dir);
});
after(() => server.close());

const api = async (
    path: string,
    init: { body?: unknown; token?: string; method?: string } = {},
) => {
    const res = await fetch(base + path, {
        method: init.method ?? (init.body ? "POST" : "GET"),
        headers: {
            "Content-Type": "application/json",
            "X-Admin-Password": PASSWORD,
            ...(init.token ? { Authorization: `Bearer ${init.token}` } : {}),
        },
        body: init.body ? JSON.stringify(init.body) : undefined,
    });
    return { status: res.status, body: (await res.json()) as any };
};

test("feedback na een ronde: alleen als de ronde afgelopen is, en zichtbaar voor de beheerder", async () => {
    const made = await api("/api/games", { body: { name: "Anna" } });
    const { token, playerId } = made.body;
    const code = made.body.game.code;
    const send = (body: unknown) =>
        api(`/api/games/${code}/feedback`, { body, token });

    // Nog geen ronde
    assert.equal((await send({ round: 1, rating: 4, text: "" })).status, 400);

    // Spel met een afgelopen ronde 1 en een lopende ronde 2
    const game = store.getGame(code)!;
    game.teams = [{ id: "t1", name: "Rood" }];
    game.players[0].teamId = "t1";
    game.status = "playing";
    game.results = [{ number: 1, hiderTeamId: "t1" } as any];
    game.round = { number: 2, hiderTeamId: "t1", endedAt: null } as any;
    store.saveGame(game);

    assert.equal((await send({ round: 2, rating: 4, text: "" })).status, 400);
    assert.equal((await send({ round: 1, rating: 0, text: "" })).status, 400);
    assert.equal((await send({ round: 1, rating: 6, text: "" })).status, 400);
    assert.equal(
        (await send({ round: 1, rating: 4, text: "x".repeat(2001) })).status,
        400,
    );
    assert.equal(
        (
            await api(`/api/games/${code}/feedback`, {
                body: { round: 1, rating: 4 },
            })
        ).status,
        401,
    );

    assert.equal(
        (await send({ round: 1, rating: 4, text: " Leuk, maar lang " })).status,
        200,
    );
    // Opnieuw sturen past aan, het telt niet dubbel
    assert.equal(
        (await send({ round: 1, rating: 5, text: "Top" })).status,
        200,
    );

    const list = await api("/api/admin/feedback");
    assert.equal(list.status, 200);
    assert.equal(list.body.feedback.length, 1);
    assert.deepEqual(
        { ...list.body.feedback[0], id: 0, createdAt: 0 },
        {
            id: 0,
            gameCode: code,
            round: 1,
            playerId,
            playerName: "Anna",
            teamName: "Rood",
            role: "hider",
            rating: 5,
            text: "Top",
            createdAt: 0,
        },
    );

    // Een net afgelopen (nog niet afgesloten) ronde telt ook
    const fresh = store.getGame(code)!;
    fresh.round!.endedAt = Date.now();
    store.saveGame(fresh);
    assert.equal((await send({ round: 2, rating: 3, text: "" })).status, 200);
    assert.equal((await api("/api/admin/feedback")).body.feedback.length, 2);

    // Feedback blijft na het opruimen van het spel
    store.deleteGame(code);
    const kept = (await api("/api/admin/feedback")).body.feedback;
    assert.equal(kept.length, 2);

    assert.equal(
        (await api(`/api/admin/feedback/${kept[0].id}`, { method: "DELETE" }))
            .status,
        200,
    );
    assert.equal((await api("/api/admin/feedback")).body.feedback.length, 1);
    assert.equal(
        (await api("/api/admin/feedback/9999", { method: "DELETE" })).status,
        404,
    );
});

test("losse feedback kan altijd, zonder ronde en zonder cijfer", async () => {
    const made = await api("/api/games", { body: { name: "Bram" } });
    const { token } = made.body;
    const code = made.body.game.code;
    const send = (body: unknown) =>
        api(`/api/games/${code}/feedback`, { body, token });

    assert.equal((await send({ text: "  " })).status, 400);
    assert.equal((await send({ text: "Knop", rating: 9 })).status, 400);
    assert.equal((await send({ text: "De knop is klein" })).status, 200);
    assert.equal((await send({ text: "Nog iets", rating: 2 })).status, 200);
    const mine = (await api("/api/admin/feedback")).body.feedback.filter(
        (f: any) => f.gameCode === code,
    );
    assert.equal(mine.length, 2);
    assert.ok(mine.every((f: any) => f.round === null));
    assert.deepEqual(mine.map((f: any) => f.rating).sort(), [2, null]);

    // Niet eindeloos veel
    for (let i = 0; i < 25; i++) await send({ text: `x${i}` });
    assert.equal((await send({ text: "te veel" })).status, 400);
});
