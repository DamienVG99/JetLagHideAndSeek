import assert from "node:assert/strict";
import { test } from "node:test";

import { distanceMeters, seekerInZone, updateEndgame } from "../src/endgame.ts";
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
