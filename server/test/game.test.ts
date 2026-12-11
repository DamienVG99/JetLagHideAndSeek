import assert from "node:assert/strict";
import { test } from "node:test";

import { join } from "node:path";

import { loadContent } from "../src/content.ts";
import { addPlayer, applyAction, createGame, GameError } from "../src/game.ts";

const content = await loadContent(join(import.meta.dirname, "../examples"));

const setup = () => {
    let { game, player: host } = createGame("Host");
    const a = addPlayer(game, "Anna");
    const b = addPlayer(a.game, "Bram");
    game = b.game;
    game = applyAction(game, host.id, { type: "create-team", name: "Rood" });
    game = applyAction(game, b.player.id, {
        type: "create-team",
        name: "Blauw",
    });
    const [rood, blauw] = game.teams;
    game = applyAction(game, a.player.id, {
        type: "join-team",
        teamId: rood.id,
    });
    return { game, host, anna: a.player, bram: b.player, rood, blauw };
};

const fails = (fn: () => unknown, message: RegExp) =>
    assert.throws(
        fn,
        (e: unknown) => e instanceof GameError && message.test(e.message),
    );

test("teams: wie een team maakt, komt erin; meerdere spelers per team", () => {
    const { game, host, anna, bram, rood, blauw } = setup();
    const teamOf = (id: string) =>
        game.players.find((p) => p.id === id)!.teamId;
    assert.equal(teamOf(host.id), rood.id);
    assert.equal(teamOf(anna.id), rood.id);
    assert.equal(teamOf(bram.id), blauw.id);
});

test("alleen de spelleider mag spelers verplaatsen en starten", () => {
    const { game, anna, bram, blauw } = setup();
    fails(
        () =>
            applyAction(game, anna.id, {
                type: "move-player",
                playerId: bram.id,
                teamId: null,
            }),
        /spelleider/,
    );
    fails(() => applyAction(game, anna.id, { type: "start" }), /spelleider/);
    fails(
        () =>
            applyAction(game, anna.id, {
                type: "set-hider-team",
                teamId: blauw.id,
            }),
        /spelleider/,
    );
});

test("starten vereist teams, verstoppers en een speelgebied", () => {
    let { game, host, blauw } = setup();
    fails(() => applyAction(game, host.id, { type: "start" }), /verstopt/);
    game = applyAction(game, host.id, {
        type: "set-hider-team",
        teamId: blauw.id,
    });
    fails(() => applyAction(game, host.id, { type: "start" }), /speelgebied/);
    game = applyAction(game, host.id, {
        type: "set-map",
        map: { location: 1 },
    });
    fails(() => applyAction(game, host.id, { type: "start" }), /regels/);
    game = applyAction(game, host.id, { type: "set-size", size: "large" });
    game = applyAction(game, host.id, { type: "start" }, { content });
    assert.equal(game.status, "playing");
    assert.equal(game.round?.number, 1);
});

test("vragen pas als het spel loopt; teams wisselen dan niet meer", () => {
    let { game, host, anna, blauw } = setup();
    fails(
        () =>
            applyAction(game, anna.id, {
                type: "set-questions",
                questions: [],
            }),
        /spel loopt niet/,
    );
    game = applyAction(game, host.id, {
        type: "set-hider-team",
        teamId: blauw.id,
    });
    game = applyAction(game, host.id, { type: "set-map", map: {} });
    game = applyAction(game, host.id, { type: "set-size", size: "large" });
    game = applyAction(game, host.id, { type: "start" }, { content });
    game = applyAction(game, anna.id, {
        type: "set-questions",
        questions: [{ id: "radius", key: 1 }],
    });
    assert.deepEqual(game.questions, [{ id: "radius", key: 1 }]);
    fails(
        () =>
            applyAction(game, anna.id, { type: "join-team", teamId: blauw.id }),
        /lobby/,
    );
});

test("onbekende of kapotte acties worden geweigerd", () => {
    const { game, anna } = setup();
    fails(
        () => applyAction(game, anna.id, { type: "hack" }),
        /Ongeldige actie/,
    );
    fails(
        () => applyAction(game, "niemand", { type: "start" }),
        /Speler bestaat niet/,
    );
});
