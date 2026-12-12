import assert from "node:assert/strict";
import { test } from "node:test";

import {
    distanceMeters,
    seekerInZone,
    updateEndgame,
    visiblePositions,
} from "../src/endgame.ts";
import type { Game } from "../src/game.ts";

const MIN = 60_000;
const T0 = 1_000_000;

/** Minimale stand: zoeker "s", verstopper "h", halte op (51, 5), zone van 500 m. */
const game = (extra: Partial<Game["round"] & object> = {}): Game =>
    ({
        status: "playing",
        players: [
            { id: "s", name: "S", teamId: "a" },
            { id: "h", name: "H", teamId: "b" },
        ],
        options: { hidingZone: { radius: 500, unit: "meters" } },
        content: null,
        round: {
            hiderTeamId: "b",
            hidingEndsAt: T0,
            endedAt: null,
            hiderStop: { lat: 51, lng: 5, name: "X" },
            endgameAt: null,
            moves: [],
            log: [],
            ...extra,
        },
        version: 1,
        updatedAt: 0,
    }) as unknown as Game;

// 0.002 graden breedtegraad is ongeveer 222 m
const near = { lat: 51.002, lng: 5, at: T0 + MIN };
const far = { lat: 51.02, lng: 5, at: T0 + MIN };

test("afstand in meters", () => {
    const d = distanceMeters({ lat: 51, lng: 5 }, { lat: 51.002, lng: 5 });
    assert.ok(d > 200 && d < 240);
});

test("endgame begint binnen de zone en stopt erbuiten", () => {
    const g = game();
    const start = updateEndgame(g, new Map([["s", near]]), T0 + MIN)!;
    assert.equal(start.round!.endgameAt, T0 + MIN);
    assert.equal(start.round!.log.at(-1)!.kind, "endgame");
    const stop = updateEndgame(
        start,
        new Map([["s", { ...far, at: T0 + 2 * MIN }]]),
        T0 + 2 * MIN,
    )!;
    assert.equal(stop.round!.endgameAt, null);
    assert.equal(stop.round!.log.at(-1)!.kind, "endgame-end");
});

test("geen endgame zonder halte, zonder verse positie of bij de verstoppers", () => {
    const withoutStop = game({ hiderStop: null });
    assert.equal(
        seekerInZone(withoutStop, new Map([["s", near]]), T0 + MIN),
        false,
    );
    assert.equal(
        seekerInZone(game(), new Map([["s", near]]), T0 + 10 * MIN),
        false,
    );
    assert.equal(seekerInZone(game(), new Map([["h", near]]), T0 + MIN), false);
    assert.equal(seekerInZone(game(), undefined, T0 + MIN), false);
});

test("geen endgame tijdens de verstoptijd of zonder bekende straal", () => {
    assert.equal(updateEndgame(game(), new Map([["s", near]]), T0 - MIN), null);
    const noZone = game();
    noZone.options = { ...noZone.options, hidingZone: null };
    assert.equal(updateEndgame(noZone, new Map([["s", near]]), T0 + MIN), null);
});

test("verstopteam ziet de zoekers altijd, zoekers zien de verstoppers niet", () => {
    const g = {
        ...game({ startedAt: T0 - 60 * MIN }),
        players: [
            { id: "s", name: "S", teamId: "a" },
            { id: "s2", name: "S2", teamId: "a" },
            { id: "h", name: "H", teamId: "b" },
            { id: "h2", name: "H2", teamId: "b" },
        ],
    } as unknown as Game;
    // Oude positie (20 min) van een zoeker telt mee, met leeftijd in `at`.
    const old = { lat: 51.01, lng: 5, at: T0 - 20 * MIN };
    const known = new Map([
        ["s", near],
        ["s2", old],
        ["h2", far],
    ]);
    const now = T0 + 2 * MIN;
    const forHider = visiblePositions(g, "h", known, now);
    assert.deepEqual(forHider.map((p) => [p.playerId, p.seeker]).sort(), [
        ["s", true],
        ["s2", true],
    ]);
    // Zoekers zien zonder live delen niemand, en nooit de verstoppers.
    assert.deepEqual(visiblePositions(g, "s", known, now), []);
    // Met live delen: alleen de eigen teamgenoten.
    const shared = { ...g, options: { ...g.options, shareLocations: true } };
    assert.deepEqual(
        visiblePositions(shared as Game, "s", known, now).map(
            (p) => p.playerId,
        ),
        [],
    ); // s2 is te oud voor live delen
    assert.deepEqual(
        visiblePositions(shared as Game, "h", known, now)
            .map((p) => p.playerId)
            .sort(),
        ["h2", "s", "s2"],
    );
});

test("geen zoekers na de ronde of van voor de ronde", () => {
    const ended = game({ startedAt: T0, endedAt: T0 + 5 * MIN });
    assert.deepEqual(
        visiblePositions(ended, "h", new Map([["s", near]]), T0 + 6 * MIN),
        [],
    );
    const fresh = game({ startedAt: T0 + 30 * MIN });
    assert.deepEqual(
        visiblePositions(fresh, "h", new Map([["s", near]]), T0 + 31 * MIN),
        [],
    );
});
