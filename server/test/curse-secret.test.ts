import assert from "node:assert/strict";
import { test } from "node:test";

import { gameEvents } from "../src/notify.ts";
import { type Content, cardsFileSchema, rulesSchema } from "../src/content.ts";
import {
    addPlayer,
    payCurse,
    applyAction,
    createGame,
    type Game,
    GameError,
    viewFor,
} from "../src/game.ts";

// Testkaarten: alleen effecten, verzonnen titels.
const curse = (id: string, castingCost: object, extra: object = {}) => ({
    id,
    type: "curse",
    title: id,
    text: "Tekst met {km} km.",
    variables: { km: { small: 1, medium: 2, large: 3 } },
    effect: { kind: "curse", durationMinutes: 10, blocksQuestions: true },
    castingCost,
    ...extra,
});
const cards = cardsFileSchema.parse({
    cards: [
        {
            id: "bonus",
            type: "time-bonus",
            title: "B",
            effect: { kind: "time-bonus", minutes: 10 },
        },
        { id: "veto", type: "powerup", title: "V", effect: { kind: "veto" } },
        { id: "move", type: "powerup", title: "M", effect: { kind: "move" } },
        curse("c-tijdbonus", {
            kind: "discard-cards",
            count: 1,
            cardType: "time-bonus",
        }),
        curse("c-aantal", {
            kind: "discard-cards",
            count: { small: 1, medium: 2, large: 3 },
        }),
        curse("c-hand", { kind: "discard-hand" }),
        curse("c-opdracht", { kind: "task", proof: "photo" }),
        curse("c-klus", { kind: "task", proof: "none" }),
        curse("c-dobbel", { kind: "dice", noEffect: "even" }),
        curse("c-afstand", {
            kind: "seekers-condition",
            minDistanceKm: { small: 1, medium: 2, large: 3 },
        }),
        curse("c-binnen", {
            kind: "seekers-condition",
            text: "Binnen {distance} van iets verzonnens",
            maxDistanceKm: { small: 0.2, medium: 0.3, large: 0.5 },
        }),
        curse("c-tekst", {
            kind: "seekers-condition",
            text: "Allemaal op één been",
        }),
    ],
}).cards;
const rules = rulesSchema.parse({
    hidingMinutes: 30,
    handLimit: 4,
    categories: Object.fromEntries(
        ["matching", "measuring", "radius", "thermometer", "tentacles"].map(
            (c) => [c, { draw: 2, keep: 1, answerMinutes: 5 }],
        ),
    ),
});
const content: Content = {
    ok: true,
    cards,
    expansions: [],
    rules,
    errors: [],
    loadedAt: 0,
};

const MIN = 60_000;
const T0 = 1_000_000;

const fails = (fn: () => unknown, message: RegExp) =>
    assert.throws(
        fn,
        (e: unknown) => e instanceof GameError && message.test(e.message),
    );

const radius = (key: number, r = 1) => ({
    id: "radius",
    key,
    data: { lat: 51, lng: 5, radius: r, unit: "kilometers", within: true },
});

/** Zoeker Anna, verstopper Bram, met een vaste hand en een stapel bekende kaarten. */
const setup = (hand: string[], deck = ["bonus#9", "move#9", "veto#9"]) => {
    let { game, player: host } = createGame("Host");
    const a = addPlayer(game, "Anna");
    const b = addPlayer(a.game, "Bram");
    game = b.game;
    const at = (minutes: number) => ({ content, now: T0 + minutes * MIN });
    game = applyAction(
        game,
        host.id,
        { type: "create-team", name: "Rood" },
        at(0),
    );
    game = applyAction(
        game,
        b.player.id,
        { type: "create-team", name: "Blauw" },
        at(0),
    );
    const [rood, blauw] = game.teams;
    game = applyAction(
        game,
        a.player.id,
        { type: "join-team", teamId: rood.id },
        at(0),
    );
    game = applyAction(
        game,
        host.id,
        { type: "set-hider-team", teamId: blauw.id },
        at(0),
    );
    game = applyAction(game, host.id, { type: "set-map", map: {} }, at(0));
    game = applyAction(game, host.id, { type: "start" }, at(0));
    game = { ...game, round: { ...game.round!, hand, deck } };
    let current: Game = game;
    return {
        anna: a.player.id,
        bram: b.player.id,
        get game() {
            return current;
        },
        act(who: string, action: object, minutes: number) {
            current = applyAction(current, who, action, at(minutes));
            return current;
        },
    };
};

const play = (g: ReturnType<typeof setup>, card: string, extra = {}, at = 31) =>
    g.act(g.bram, { type: "play-card", card, ...extra }, at);

const seekerView = (g: ReturnType<typeof setup>) =>
    viewFor(g.game, g.anna, T0 + 35 * MIN).round!;

test("zoekers zien de handgrootte en de stapels niet, verstoppers wel", () => {
    const g = setup(["bonus#1", "veto#1"]);
    const seeker = seekerView(g);
    assert.equal(seeker.handCount, null);
    assert.equal(seeker.deckCount, null);
    assert.equal(seeker.discardCount, null);
    assert.equal(seeker.hand, null);
    const hider = viewFor(g.game, g.bram, T0 + 35 * MIN).round!;
    assert.equal(hider.handCount, 2);
    assert.equal(hider.deckCount, 3);
});

test("curse met opdracht: zoekers zien niets tot het bewijs binnen is", () => {
    const g = setup(["c-opdracht#1"]);
    g.act(g.anna, { type: "set-questions", questions: [radius(1)] }, 1);
    const before = g.game;
    play(g, "c-opdracht#1");
    const curseId = g.game.round!.curses[0].id;

    // Geen melding, geen curse, geen logregel, ook niet in de JSON.
    assert.deepEqual(
        gameEvents(before, g.game).filter((n) => n.to !== "hiders"),
        [],
    );
    const hiding = seekerView(g);
    assert.equal(hiding.curses.length, 0);
    assert.ok(hiding.log.every((e) => e.kind !== "play" && e.played === null));
    assert.doesNotMatch(JSON.stringify(hiding), /c-opdracht/);
    // Verstoppers zien de wachtende curse wel.
    const own = viewFor(g.game, g.bram, T0 + 35 * MIN).round!;
    assert.equal(own.curses.length, 1);
    assert.equal(own.curses[0].cost?.pending, true);

    // Na het bewijs is de curse gespeeld: nu krijgen de zoekers hem te zien.
    const paid = payCurse(
        g.game,
        g.bram,
        curseId,
        { file: { id: "x", type: "image/jpeg" } },
        T0 + 40 * MIN,
    );
    const notes = gameEvents(g.game, paid).filter((n) => n.to === "seekers");
    assert.deepEqual(
        notes.map((n) => n.title),
        ["Curse: c-opdracht"],
    );
    const shown = viewFor(paid, g.anna, T0 + 41 * MIN).round!;
    assert.equal(shown.curses.length, 1);
    assert.equal(shown.curses[0].card.title, "c-opdracht");
    assert.ok(shown.log.some((e) => e.kind === "curse-paid" && e.played));
});

test("curse met kaarten als kosten: de zoekers zien niet hoeveel er weg zijn", () => {
    const g = setup(["c-aantal#1", "bonus#1", "veto#1", "move#1"]);
    const before = g.game;
    play(g, "c-aantal#1", { castingDiscard: ["bonus#1", "veto#1"] });
    const view = seekerView(g);
    assert.equal(view.curses.length, 1);
    assert.equal(view.curses[0].cost?.discarded, undefined);
    assert.ok(view.log.every((e) => e.count === null && e.cards === null));
    assert.doesNotMatch(JSON.stringify(view), /bonus#1|veto#1/);
    assert.ok(gameEvents(before, g.game).some((n) => n.to === "seekers"));
});

test("trekken, houden en weggooien staan niet in het log van de zoekers", () => {
    const g = setup(["bonus#1", "veto#1"]);
    g.act(g.anna, { type: "set-questions", questions: [radius(1)] }, 1);
    g.act(g.anna, { type: "ask-question", key: 1 }, 31);
    g.act(g.bram, { type: "answer-question", key: 1, answer: true }, 32);
    g.act(
        g.bram,
        { type: "keep-cards", cards: [g.game.round!.offer!.cards[0]] },
        33,
    );
    const kinds = (who: string) =>
        viewFor(g.game, who, T0 + 35 * MIN).round!.log.map((e) => e.kind);
    assert.ok(kinds(g.bram).includes("draw"));
    assert.ok(kinds(g.bram).includes("keep"));
    for (const kind of ["draw", "keep", "discard"]) {
        assert.ok(!kinds(g.anna).includes(kind as any));
    }
    assert.ok(kinds(g.anna).includes("answer"));
});

test("welke kaart de verstoppers inzetten blijft geheim; alleen een curse die ingaat is te zien", () => {
    const g = setup(["veto#1", "c-klus#1", "c-hand#1"]);
    g.act(g.anna, { type: "set-questions", questions: [radius(1)] }, 1);
    g.act(g.anna, { type: "ask-question", key: 1 }, 31);
    const before = g.game;
    play(g, "veto#1", {}, 32);
    const seeker = seekerView(g);
    // De veto zelf (de vraag is geweigerd) is zichtbaar, de kaart niet.
    assert.ok(seeker.log.some((e) => e.kind === "veto"));
    assert.ok(seeker.log.every((e) => e.kind !== "play" && e.played === null));
    assert.doesNotMatch(JSON.stringify(seeker), /veto#1|"V"/);
    assert.equal(seeker.handLimit, null);
    assert.deepEqual(
        gameEvents(before, g.game)
            .filter((n) => n.to === "seekers")
            .map((n) => n.title),
        ["The hiders vetoed your Radius question"],
    );
    // De hider ziet zijn eigen kaart wel.
    const own = viewFor(g.game, g.bram, T0 + 35 * MIN).round!;
    assert.ok(
        own.log.some((e) => e.kind === "play" && e.played?.title === "V"),
    );

    // Een curse die meteen ingaat zien ze wel.
    const before2 = g.game;
    play(g, "c-hand#1", {}, 33);
    assert.equal(seekerView(g).curses.length, 1);
    assert.ok(
        seekerView(g).log.some(
            (e) => e.kind === "play" && e.played?.title === "c-hand",
        ),
    );
    assert.deepEqual(
        gameEvents(before2, g.game).map((n) => n.title),
        ["Curse: c-hand"],
    );
});
