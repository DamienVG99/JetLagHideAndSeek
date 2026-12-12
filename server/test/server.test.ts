import assert from "node:assert/strict";
import { cp, mkdtemp } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import { createServer } from "../src/server.ts";

let server: Awaited<ReturnType<typeof createServer>>;
let base: string;

before(async () => {
    const dir = await mkdtemp(join(tmpdir(), "jlhs-"));
    await cp(new URL("../examples/", import.meta.url).pathname, dir, {
        recursive: true,
    });
    server = await createServer({ dataDir: dir });
    await new Promise<void>((r) => server.http.listen(0, r));
    base = `http://127.0.0.1:${(server.http.address() as AddressInfo).port}`;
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
            ...(init.token ? { Authorization: `Bearer ${init.token}` } : {}),
        },
        body: init.body ? JSON.stringify(init.body) : undefined,
    });
    return { status: res.status, body: (await res.json()) as any };
};

const nextState = (ws: WebSocket, until: (game: any) => boolean) =>
    new Promise<any>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("geen update")), 3000);
        ws.addEventListener("message", function onMessage(event) {
            const msg = JSON.parse(String(event.data));
            if (msg.type === "state" && until(msg.game)) {
                clearTimeout(timer);
                ws.removeEventListener("message", onMessage);
                resolve(msg.game);
            }
        });
    });

test("healthcheck en inhoud", async () => {
    const res = await fetch(`${base}/healthcheck`);
    assert.equal(res.status, 200);
    const { body } = await api("/api/content");
    assert.equal(body.ok, true);
    assert.equal(body.deckSize, 13);
});

test("spel aanmaken, meedoen en live updates op een andere telefoon", async () => {
    const host = await api("/api/games", { body: { name: "Host" } });
    assert.equal(host.status, 201);
    const code: string = host.body.game.code;
    assert.match(code, /^[A-Z2-9]{6}$/);

    // Code is niet hoofdlettergevoelig
    const anna = await api(`/api/games/${code.toLowerCase()}/join`, {
        body: { name: "Anna" },
    });
    assert.equal(anna.status, 201);

    const ws = new WebSocket(
        `${base.replace("http", "ws")}/api/games/${code}/ws?token=${anna.body.token}`,
    );
    const first = await nextState(ws, () => true);
    assert.equal(first.players.length, 2);

    const update = nextState(ws, (g) => g.teams.length === 1);
    const created = await api(`/api/games/${code}/actions`, {
        token: host.body.token,
        body: { action: { type: "create-team", name: "Rood" } },
    });
    assert.equal(created.status, 200);
    const seen = await update;
    assert.equal(seen.teams[0].name, "Rood");
    ws.close();
});

test("zonder geldig token geen toegang; verwijderde speler eruit", async () => {
    const host = await api("/api/games", { body: { name: "Host" } });
    const code = host.body.game.code;
    const bram = await api(`/api/games/${code}/join`, {
        body: { name: "Bram" },
    });

    assert.equal(
        (await api(`/api/games/${code}`, { token: "fout" })).status,
        401,
    );
    assert.equal(
        (await api(`/api/games/${code}`, { token: bram.body.token })).status,
        200,
    );

    const notHost = await api(`/api/games/${code}/actions`, {
        token: bram.body.token,
        body: { action: { type: "start" } },
    });
    assert.equal(notHost.status, 403);
    assert.match(notHost.body.error, /spelleider/);

    await api(`/api/games/${code}/actions`, {
        token: host.body.token,
        body: {
            action: { type: "remove-player", playerId: bram.body.playerId },
        },
    });
    assert.equal(
        (await api(`/api/games/${code}`, { token: bram.body.token })).status,
        401,
    );
    assert.equal((await api("/api/games/NOPE99", { token: "x" })).status, 404);
});

test("oude spellen zonder nieuwere velden laten de server niet vallen", async () => {
    const { normalizeGame } = await import("../src/store.ts");
    // Spel uit een oudere versie: ronde zonder curses, resultaat zonder score
    const old = normalizeGame({
        code: "OLD123",
        status: "playing",
        players: [],
        teams: [],
        round: { number: 1, log: [], asked: [], hand: [] },
        results: [{ seekingMs: 5 }],
    });
    assert.deepEqual(old.round!.curses, []);
    assert.equal(old.round!.handLimitBonus, 0);
    assert.equal(old.results[0].scoreMs, 5);
    assert.deepEqual(old.disabledExpansions, []);
});

test("te vaak spel maken of meedoen geeft 429, per adres", async () => {
    const dir = await mkdtemp(join(tmpdir(), "jlhs-"));
    await cp(new URL("../examples/", import.meta.url).pathname, dir, {
        recursive: true,
    });
    const limited = await createServer({
        dataDir: dir,
        limits: {
            create: { max: 2, windowMs: 60_000 },
            join: { max: 2, windowMs: 60_000 },
        },
    });
    await new Promise<void>((r) => limited.http.listen(0, r));
    const url = `http://127.0.0.1:${(limited.http.address() as AddressInfo).port}`;
    const post = (path: string, forwarded: string, body: unknown = {}) =>
        fetch(url + path, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "X-Forwarded-For": forwarded,
            },
            body: JSON.stringify(body),
        });
    try {
        // Een client kan zelf een adres vooraan meesturen: dat telt niet.
        const first = await post("/api/games", "1.1.1.1, 9.9.9.9", {
            name: "Anna",
        });
        assert.equal(first.status, 201);
        assert.equal(
            (await post("/api/games", "2.2.2.2, 9.9.9.9", { name: "A" }))
                .status,
            201,
        );
        assert.equal(
            (await post("/api/games", "3.3.3.3, 9.9.9.9", { name: "A" }))
                .status,
            429,
        );
        // Een ander adres zit er niet aan vast
        assert.equal(
            (await post("/api/games", "4.4.4.4, 8.8.8.8", { name: "A" }))
                .status,
            201,
        );
        const { game } = (await first.json()) as any;
        const join = (n: string) =>
            post(`/api/games/${game.code}/join`, "7.7.7.7", { name: n });
        assert.equal((await join("Bram")).status, 201);
        assert.equal((await join("Cor")).status, 201);
        assert.equal((await join("Dirk")).status, 429);
        // Ook foute codes tellen mee (tegen het raden van codes)
        assert.equal(
            (await post("/api/games/NOPE99/join", "6.6.6.6", { name: "x" }))
                .status,
            404,
        );
    } finally {
        await limited.close();
    }
});

test("sessies die lang niet gebruikt zijn, verlopen", async () => {
    const { Store, SESSION_MAX_IDLE_DAYS } = await import("../src/store.ts");
    const store = new Store(await mkdtemp(join(tmpdir(), "jlhs-")));
    const day = 24 * 60 * 60 * 1000;
    try {
        const token = store.createSession("ABC123", "p1");
        const now = Date.now();
        assert.equal(store.findSession("ABC123", token, now), "p1");
        // Gebruik verlengt de sessie
        const later = now + (SESSION_MAX_IDLE_DAYS - 1) * day;
        assert.equal(store.findSession("ABC123", token, later), "p1");
        const muchLater = later + (SESSION_MAX_IDLE_DAYS - 1) * day;
        assert.equal(store.findSession("ABC123", token, muchLater), "p1");
        // Te lang weg: verlopen
        const expired = muchLater + (SESSION_MAX_IDLE_DAYS + 1) * day;
        assert.equal(store.findSession("ABC123", token, expired), null);
        assert.equal(store.findSession("ABC123", token, muchLater), null);

        // Opruimen
        const other = store.createSession("ABC123", "p2");
        assert.equal(store.purgeSessions(Date.now(), SESSION_MAX_IDLE_DAYS), 0);
        assert.equal(
            store.purgeSessions(Date.now() + 40 * day, SESSION_MAX_IDLE_DAYS),
            1,
        );
        assert.equal(store.findSession("ABC123", other), null);
    } finally {
        store.close();
    }
});
