import assert from "node:assert/strict";
import { cp, mkdtemp } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import { loadContent } from "../src/content.ts";
import {
    addPlayer,
    applyAction,
    createGame,
    GameError,
    viewFor,
} from "../src/game.ts";
import { createServer } from "../src/server.ts";

const content = await loadContent(join(import.meta.dirname, "../examples"));

const fails = (fn: () => unknown, message: RegExp) =>
    assert.throws(
        fn,
        (e: unknown) => e instanceof GameError && message.test(e.message),
    );

/** Rood: host + Anna (zoekers). Blauw: Bram (verstoppers). */
const setup = () => {
    let { game, player: host } = createGame("Host");
    const a = addPlayer(game, "Anna");
    const b = addPlayer(a.game, "Bram");
    game = b.game;
    const act = (who: string, action: object, now = 1_000_000) =>
        (game = applyAction(game, who, action, { content, now }));
    act(host.id, { type: "create-team", name: "Rood" });
    act(b.player.id, { type: "create-team", name: "Blauw" });
    act(a.player.id, { type: "join-team", teamId: game.teams[0].id });
    act(host.id, { type: "set-hider-team", teamId: game.teams[1].id });
    act(host.id, { type: "set-map", map: {} });
    act(host.id, { type: "set-size", size: "large" });
    return {
        host: host.id,
        anna: a.player.id,
        bram: b.player.id,
        get game() {
            return game;
        },
        act,
    };
};

test("opties: alleen de spelleider; posities standaard uit, berichten aan", () => {
    const s = setup();
    assert.equal(s.game.options.shareLocations, false);
    assert.equal(s.game.options.chat, true);
    assert.ok(s.game.options.stopFilters.includes("[highway=bus_stop]"));
    fails(
        () =>
            s.act(s.anna, {
                type: "set-option",
                option: "shareLocations",
                value: true,
            }),
        /spelleider/,
    );
    s.act(s.host, {
        type: "set-option",
        option: "shareLocations",
        value: true,
    });
    assert.equal(s.game.options.shareLocations, true);
});

test("haltes: alleen bekende filters, alleen de spelleider, alleen in de lobby", () => {
    const s = setup();
    s.act(s.host, {
        type: "set-stop-filters",
        filters: ["[railway=station]", "[highway=bus_stop]"],
    });
    assert.deepEqual(s.game.options.stopFilters, [
        "[railway=station]",
        "[highway=bus_stop]",
    ]);
    // Geen eigen Overpass-filters (die komen in zoekopdrachten terecht)
    fails(
        () =>
            s.act(s.host, {
                type: "set-stop-filters",
                filters: ["[amenity=pub](around:1,0,0);out;"],
            }),
        /Ongeldige actie/,
    );
    fails(
        () =>
            s.act(s.anna, {
                type: "set-stop-filters",
                filters: ["[railway=station]"],
            }),
        /spelleider/,
    );
});

test("berichten: teamberichten alleen voor het eigen team", () => {
    const s = setup();
    s.act(s.anna, {
        type: "send-message",
        text: "Wij gaan naar het station",
        to: "team",
    });
    s.act(s.bram, {
        type: "send-message",
        text: "Succes allemaal!",
        to: "all",
    });
    const forHost = viewFor(s.game, s.host).messages.map((m) => m.text);
    const forBram = viewFor(s.game, s.bram).messages.map((m) => m.text);
    assert.deepEqual(forHost, [
        "Wij gaan naar het station",
        "Succes allemaal!",
    ]);
    assert.deepEqual(forBram, ["Succes allemaal!"]);

    s.act(s.host, { type: "set-option", option: "chat", value: false });
    fails(
        () => s.act(s.anna, { type: "send-message", text: "Hoi", to: "all" }),
        /staan uit/,
    );
});

test("na de ronde: gestelde vragen en verstopplek bewaard voor de tijdlijn", () => {
    const s = setup();
    const T0 = 1_000_000;
    s.act(s.host, { type: "start" }, T0);
    s.act(
        s.anna,
        {
            type: "set-questions",
            questions: [
                { id: "radius", key: 1, data: { lat: 52, lng: 5 } },
                { id: "radius", key: 2, data: { lat: 51, lng: 4 } },
            ],
        },
        T0,
    );
    // De zoektijd begint pas als het verstopteam is vastgezet.
    const stop = { lat: 52.1, lng: 5.1 };
    s.act(
        s.bram,
        { type: "set-hider-stop", from: stop, ...stop, name: "Halte" },
        T0 + 31 * 60_000,
    );
    s.act(s.anna, { type: "ask-question", key: 1 }, T0 + 32 * 60_000);
    s.act(s.anna, { type: "claim-found" }, T0 + 40 * 60_000);
    s.act(
        s.bram,
        { type: "confirm-found", location: { lat: 52.1, lng: 5.1 } },
        T0 + 41 * 60_000,
    );
    const result = s.game.results[0];
    assert.deepEqual(result.hiderLocation, { lat: 52.1, lng: 5.1 });
    // Alleen de gestelde vraag, niet het ontwerp
    assert.deepEqual(
        result.questions.map((q: any) => q.key),
        [1],
    );
});

// ---------- Posities via de server ----------

let server: Awaited<ReturnType<typeof createServer>>;
let base: string;
before(async () => {
    const dir = await mkdtemp(join(tmpdir(), "jlhs-social-"));
    await cp(new URL("../examples/", import.meta.url).pathname, dir, {
        recursive: true,
    });
    server = await createServer({ dataDir: dir });
    await new Promise<void>((r) => server.http.listen(0, r));
    base = `http://127.0.0.1:${(server.http.address() as AddressInfo).port}`;
});
after(() => server.close());

const api = async (path: string, body?: unknown, token?: string) => {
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

/** Verzamelt de laatste positie-update per verbinding. */
const listen = (code: string, token: string) => {
    const ws = new WebSocket(
        `${base.replace("http", "ws")}/api/games/${code}/ws?token=${token}`,
    );
    const state = { latest: null as any[] | null, ws };
    ws.addEventListener("message", (event) => {
        const msg = JSON.parse(String(event.data));
        if (msg.type === "positions") state.latest = msg.positions;
    });
    return new Promise<typeof state>((resolve) =>
        ws.addEventListener("open", () => resolve(state)),
    );
};

const until = async (check: () => boolean) => {
    for (let i = 0; i < 50 && !check(); i++) {
        await new Promise((r) => setTimeout(r, 40));
    }
};

test("posities: teamgenoten als delen aan staat, zoekers altijd voor het verstopteam", async () => {
    const host = await api("/api/games", { name: "Host" });
    const code = host.body.game.code;
    const anna = await api(`/api/games/${code}/join`, { name: "Anna" });
    const bram = await api(`/api/games/${code}/join`, { name: "Bram" });
    const act = (token: string, action: object) =>
        api(`/api/games/${code}/actions`, { action }, token);
    await act(host.body.token, { type: "create-team", name: "Rood" });
    await act(bram.body.token, { type: "create-team", name: "Blauw" });
    const teams = (
        await act(host.body.token, { type: "rename-self", name: "Host" })
    ).body.game.teams;
    await act(anna.body.token, { type: "join-team", teamId: teams[0].id });
    await act(host.body.token, { type: "set-hider-team", teamId: teams[1].id });
    await act(host.body.token, { type: "set-map", map: {} });
    await act(host.body.token, { type: "set-size", size: "large" });
    await act(host.body.token, { type: "start" });

    const position = { lat: 52.37, lng: 4.89 };
    assert.equal(
        (await api(`/api/games/${code}/position`, position, anna.body.token))
            .status,
        409,
    );
    await act(host.body.token, {
        type: "set-option",
        option: "shareLocations",
        value: true,
    });

    const hostWs = await listen(code, host.body.token);
    const bramWs = await listen(code, bram.body.token);
    await api(`/api/games/${code}/position`, position, anna.body.token);
    await until(() => (hostWs.latest?.length ?? 0) > 0);
    // Teamgenoot ziet Anna; de verstopper ook, als zoeker
    assert.equal(hostWs.latest![0].playerId, anna.body.playerId);
    assert.equal(hostWs.latest![0].lat, 52.37);
    assert.equal(hostWs.latest![0].seeker, undefined);
    await until(() => (bramWs.latest?.length ?? 0) > 0);
    assert.equal(bramWs.latest![0].playerId, anna.body.playerId);
    assert.equal(bramWs.latest![0].seeker, true);

    // Delen uit: teamgenoten verdwijnen, het verstopteam ziet de zoeker nog
    await act(host.body.token, {
        type: "set-option",
        option: "shareLocations",
        value: false,
    });
    await until(() => hostWs.latest?.length === 0);
    assert.deepEqual(hostWs.latest, []);
    assert.equal(bramWs.latest![0].playerId, anna.body.playerId);
    hostWs.ws.close();
    bramWs.ws.close();
});

test("verstopgebied: straal per spelgrootte, lobby-keuze gaat voor", () => {
    assert.ok(content.ok);
    // Standaard 1 km; de grootte "large" heeft 9 mijl.
    const withZone = {
        ...content,
        rules: {
            ...content.rules,
            hidingZone: { radius: 1, unit: "kilometers" as const },
            sizes: {
                ...content.rules.sizes,
                large: {
                    hidingMinutes: 30,
                    hidingZone: { radius: 9, unit: "miles" as const },
                },
            },
        },
    };
    const start = (zone?: object | null, size = "medium") => {
        const s = setup();
        s.act(s.host, { type: "set-size", size });
        if (zone !== undefined) {
            s.act(s.host, { type: "set-hiding-zone", zone });
        }
        return applyAction(
            s.game,
            s.host,
            { type: "start" },
            { content: withZone, now: 1_000_000 },
        );
    };
    // Niets gekozen, grootte zonder eigen straal: de standaard.
    assert.deepEqual(start().content?.rules.hidingZone, {
        radius: 1,
        unit: "kilometers",
    });
    // Grootte met een eigen straal: die geldt.
    assert.deepEqual(start(undefined, "large").content?.rules.hidingZone, {
        radius: 9,
        unit: "miles",
    });
    // Lobby-keuze gaat voor op de straal van de grootte.
    assert.deepEqual(
        start({ radius: 300, unit: "meters" }, "large").content?.rules
            .hidingZone,
        { radius: 300, unit: "meters" },
    );
    // Gekozen in de lobby: die geldt.
    assert.deepEqual(
        start({ radius: 300, unit: "meters" }).content?.rules.hidingZone,
        { radius: 300, unit: "meters" },
    );
    // Terug naar de standaard.
    assert.deepEqual(start(null).content?.rules.hidingZone, {
        radius: 1,
        unit: "kilometers",
    });
});

test("verstopgebied: alleen de spelleider, in de lobby, met een redelijke straal", () => {
    const s = setup();
    assert.equal(s.game.options.hidingZone, null);
    fails(
        () =>
            s.act(s.anna, {
                type: "set-hiding-zone",
                zone: { radius: 500, unit: "meters" },
            }),
        /spelleider/,
    );
    fails(
        () =>
            s.act(s.host, {
                type: "set-hiding-zone",
                zone: { radius: 500, unit: "miles" },
            }),
        /te groot/,
    );
    fails(
        () =>
            s.act(s.host, {
                type: "set-hiding-zone",
                zone: { radius: -1, unit: "meters" },
            }),
        /Ongeldige actie/,
    );
    s.act(s.host, { type: "start" });
    fails(
        () =>
            s.act(s.host, {
                type: "set-hiding-zone",
                zone: { radius: 500, unit: "meters" },
            }),
        /lobby/,
    );
});
