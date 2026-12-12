import assert from "node:assert/strict";
import { cp, mkdtemp } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import type { Game } from "../src/game.ts";
import { computeStanding, type GroupResult } from "../src/groups.ts";
import { createServer } from "../src/server.ts";

const MIN = 60_000;

const result = (
    gameCode: string,
    round: number,
    startedAt: number,
    teamName: string,
    members: string[],
    minutes: number,
): GroupResult => ({
    gameCode,
    round,
    startedAt,
    endedAt: startedAt + minutes * MIN,
    teamName,
    members,
    seekingMs: minutes * MIN,
    bonusMinutes: 0,
    scoreMs: minutes * MIN,
});

test("stand: teams met een andere naam maar dezelfde spelers tellen samen", () => {
    const standing = computeStanding({ code: "ABC234", name: "Vrijdag" }, [
        result("G1", 1, 1000, "Rood", ["Anna", "Bram"], 30),
        result("G1", 2, 2000, "Blauw", ["Cor", "Dirk"], 50),
        result("G2", 1, 3000, "De Vossen", ["bram", "ANNA"], 45),
    ]);
    assert.equal(standing.teams.length, 2);
    // Beste score eerst: Blauw (50) vóór Rood/De Vossen (45)
    const [second, first] = standing.teams;
    assert.deepEqual(first.members.sort(), ["Anna", "Bram"]);
    assert.deepEqual(first.names, ["Rood", "De Vossen"]);
    assert.equal(first.rounds, 2);
    assert.equal(first.totalMs, 75 * MIN);
    assert.equal(first.bestMs, 45 * MIN);
    assert.equal(second.totalMs, 50 * MIN);
});

test("stand: per speler en per spel", () => {
    const standing = computeStanding({ code: "ABC234", name: "Vrijdag" }, [
        result("G1", 1, 1000, "Rood", ["Anna", "Bram"], 30),
        result("G2", 1, 3000, "Blauw", ["Anna", "Cor"], 20),
    ]);
    const anna = standing.players.find((p) => p.name === "Anna")!;
    assert.equal(anna.rounds, 2);
    assert.equal(anna.totalMs, 50 * MIN);
    assert.equal(anna.bestMs, 30 * MIN);
    assert.equal(standing.players[0].name, "Anna"); // beste 30 min
    // Nieuwste spel eerst
    assert.deepEqual(
        standing.games.map((g) => g.code),
        ["G2", "G1"],
    );
    assert.equal(
        computeStanding({ code: "X", name: "Leeg" }, []).teams.length,
        0,
    );
});

let server: Awaited<ReturnType<typeof createServer>>;
let base: string;

before(async () => {
    const dir = await mkdtemp(join(tmpdir(), "jlhs-groups-"));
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

/** Zet een afgeronde ronde in een spel (zonder een heel spel te spelen). */
const addResult = (code: string, teamName: string, names: string[]) => {
    const game = server.store.getGame(code)!;
    const teamId = `t-${teamName}`;
    const next: Game = {
        ...game,
        teams: [...game.teams, { id: teamId, name: teamName }],
        players: game.players.map((p) =>
            names.includes(p.name) ? { ...p, teamId } : p,
        ),
        results: [
            ...game.results,
            {
                number: game.results.length + 1,
                hiderTeamId: teamId,
                startedAt: 1000 * (game.results.length + 1),
                hidingEndsAt: 0,
                pausedMs: 0,
                endedAt: 0,
                seekingMs: 20 * MIN,
                bonusMinutes: 0,
                finalHand: [],
                scoreMs: 20 * MIN,
                asked: [],
                questions: [],
                hiderLocation: null,
                log: [],
            },
        ],
    };
    server.store.saveGame(next);
};

test("speelgroep: aanmaken, spel koppelen en stand over spellen", async () => {
    const group = await api("/api/groups", { body: { name: "Spelavond" } });
    assert.equal(group.status, 201);
    const groupCode = group.body.group.code as string;

    const a = await api("/api/games", {
        body: { name: "Anna", groupCode },
    });
    assert.equal(a.status, 201);
    assert.equal(a.body.game.groupCode, groupCode);
    // Een spel zonder groep, later gekoppeld door de spelleider
    const b = await api("/api/games", { body: { name: "Anna" } });
    assert.equal(b.body.game.groupCode, null);

    addResult(a.body.game.code, "Rood", ["Anna"]);
    addResult(b.body.game.code, "Vossen", ["Anna"]);

    // Alleen de spelleider koppelt
    const joined = await api(`/api/games/${b.body.game.code}/join`, {
        body: { name: "Bram" },
    });
    const denied = await api(`/api/games/${b.body.game.code}/group`, {
        body: { groupCode },
        token: joined.body.token,
    });
    assert.equal(denied.status, 403);
    const linked = await api(`/api/games/${b.body.game.code}/group`, {
        body: { groupCode },
        token: b.body.token,
    });
    assert.equal(linked.status, 200);
    assert.equal(linked.body.game.groupCode, groupCode);

    // Het eerste spel is nog niet gesynchroniseerd (geen actie): koppel opnieuw
    await api(`/api/games/${a.body.game.code}/group`, {
        body: { groupCode },
        token: a.body.token,
    });

    const standing = await api(`/api/groups/${groupCode.toLowerCase()}`);
    assert.equal(standing.status, 200);
    assert.equal(standing.body.group.name, "Spelavond");
    assert.equal(standing.body.games.length, 2);
    const anna = standing.body.players.find((p: any) => p.name === "Anna");
    assert.equal(anna.rounds, 2);
    assert.equal(anna.totalMs, 40 * MIN);
    // Teams met een andere naam maar dezelfde speler: één ploeg
    assert.equal(standing.body.teams.length, 1);
    assert.deepEqual(standing.body.teams[0].names.sort(), ["Rood", "Vossen"]);

    // Loskoppelen haalt de rondes uit de stand
    await api(`/api/games/${b.body.game.code}/group`, {
        body: { groupCode: null },
        token: b.body.token,
    });
    const after = await api(`/api/groups/${groupCode}`);
    assert.equal(after.body.games.length, 1);
});

test("speelgroep: fouten", async () => {
    assert.equal(
        (await api("/api/groups", { body: { name: " " } })).status,
        400,
    );
    assert.equal((await api("/api/groups/ZZZZZZ")).status, 404);
    const game = await api("/api/games", {
        body: { name: "Anna", groupCode: "ZZZZZZ" },
    });
    assert.equal(game.status, 404);
});

test("stand blijft na opruimen van het spel", async () => {
    const group = await api("/api/groups", { body: { name: "Weekend" } });
    const groupCode = group.body.group.code as string;
    const g = await api("/api/games", { body: { name: "Anna", groupCode } });
    addResult(g.body.game.code, "Rood", ["Anna"]);
    await api(`/api/games/${g.body.game.code}/group`, {
        body: { groupCode },
        token: g.body.token,
    });
    server.store.purgeIdle(Date.now() + 365 * 24 * 3600_000, 14);
    assert.equal(server.store.hasGame(g.body.game.code), false);
    const standing = await api(`/api/groups/${groupCode}`);
    assert.equal(standing.body.players[0].rounds, 1);
});
