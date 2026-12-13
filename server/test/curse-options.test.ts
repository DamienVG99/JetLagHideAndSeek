import assert from "node:assert/strict";
import { test } from "node:test";

import { type Content, cardsFileSchema, rulesSchema } from "../src/content.ts";
import { curseActive } from "../src/round.ts";
import {
    addPlayer,
    payCurse,
    applyAction,
    createGame,
    type Game,
    GameError,
    viewFor,
} from "../src/game.ts";

// Testkaarten: alleen effecten, verzonnen titels en getallen.
const curse = (id: string, effect: object, extra: object = {}) => ({
    id,
    type: "curse",
    title: id,
    text: "Verzonnen tekst met {x1}.",
    variables: { x1: { small: 5, medium: 30, large: 60 } },
    effect: { kind: "curse", ...effect },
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
        { id: "move", type: "powerup", title: "M", effect: { kind: "move" } },
        curse("c-uren", { durationVariable: "x1", durationUnit: "hours" }),
        curse("c-minuten", { durationVariable: "x1", blocksQuestions: true }),
        curse("c-grootte", {
            durationMinutes: { small: 1, medium: 7, large: 9 },
            blocksQuestions: true,
        }),
        curse("c-ronde", { untilEndOfRound: true }),
        curse("c-straf", { requiresCompletion: true, penaltyVariable: "x1" }),
        curse("c-vast", { untilEndOfRound: true, penaltyMinutes: 4 }),
        curse("c-gratis", { freeQuestions: 1 }),
        curse("c-extra", { extraDraw: { questions: 2, draw: 1 } }),
        curse("c-uit", { randomDisabledCategory: true }),
        curse("c-sluit", { excludeQuestions: 2 }),
        {
            id: "geen-endgame",
            type: "powerup",
            title: "N",
            noEndgame: true,
            effect: { kind: "veto" },
        },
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

const play = (g: ReturnType<typeof setup>, card: string, at = 31) =>
    g.act(g.bram, { type: "play-card", card }, at);
const active = (g: ReturnType<typeof setup>, minutes: number) =>
    g.game.round!.curses.map((c) => curseActive(c, T0 + minutes * MIN));

test("looptijd uit een getal van de kaart, in uren, per spelgrootte", () => {
    const g = setup(["c-uren#1", "c-minuten#1", "c-grootte#1"]);
    play(g, "c-uren#1");
    play(g, "c-minuten#1");
    play(g, "c-grootte#1");
    // Geen grootte gekozen: "medium". 30 uur, 30 minuten en 7 minuten.
    assert.deepEqual(active(g, 31 + 29), [true, true, false]);
    assert.deepEqual(active(g, 31 + 31), [true, false, false]);
    assert.equal(g.game.round!.curses[0].endsAt, T0 + 31 * MIN + 30 * 60 * MIN);
});

test("curse tot het einde van de ronde blijft actief", () => {
    const g = setup(["c-ronde#1"]);
    play(g, "c-ronde#1");
    assert.deepEqual(active(g, 31 + 600), [true]);
    assert.equal(viewFor(g.game, g.anna).round!.curses.length, 1);
});

test("overtreding melden: alleen de verstoppers, één keer, telt mee in de score", () => {
    const g = setup(["c-straf#1", "c-vast#1", "bonus#1"]);
    play(g, "c-straf#1");
    const [straf] = g.game.round!.curses;
    fails(
        () => g.act(g.anna, { type: "curse-penalty", curseId: straf.id }, 32),
        /verstopteam/,
    );
    g.act(g.bram, { type: "curse-penalty", curseId: straf.id }, 32);
    fails(
        () => g.act(g.bram, { type: "curse-penalty", curseId: straf.id }, 33),
        /al gemeld/,
    );
    play(g, "c-vast#1", 34);
    const vast = g.game.round!.curses[1];
    g.act(g.bram, { type: "curse-penalty", curseId: vast.id }, 35);
    assert.equal(g.game.round!.penaltyMinutes, 34);
    g.act(g.anna, { type: "claim-found" }, 40);
    g.act(g.bram, { type: "confirm-found" }, 41);
    // 10 (tijdbonus in hand) + 30 + 4 minuten bonus.
    assert.equal(g.game.results[0].bonusMinutes, 44);
});

test("kaart zonder penalty: geen overtreding te melden", () => {
    const g = setup(["c-ronde#1"]);
    play(g, "c-ronde#1");
    fails(
        () =>
            g.act(
                g.bram,
                { type: "curse-penalty", curseId: g.game.round!.curses[0].id },
                32,
            ),
        /geen bonus/,
    );
});

test("noEndgame: niet te spelen tijdens de endgame", () => {
    const g = setup(["geen-endgame#1", "geen-endgame#2"]);
    // Zonder open vraag werkt veto niet, maar de endgame-check komt eerst.
    g.game.round!.endgameAt = T0 + 32 * MIN;
    fails(() => play(g, "geen-endgame#2", 33), /endgame/);
});

test("schema: duur en penalty moeten kloppen", () => {
    const bad = (effect: object, variables?: object) =>
        cardsFileSchema.safeParse({
            cards: [curse("x", effect, variables ? { variables } : {})],
        }).success;
    assert.equal(bad({ durationVariable: "x1" }), true);
    assert.equal(bad({ durationVariable: "nope" }), false);
    assert.equal(bad({ penaltyVariable: "nope" }), false);
    assert.equal(bad({ durationMinutes: 5, untilEndOfRound: true }), false);
    assert.equal(bad({ penaltyMinutes: 5, penaltyVariable: "x1" }), false);
});

/** Vraag stellen en beantwoorden; geeft het aantal getrokken kaarten. */
const ask = (g: ReturnType<typeof setup>, key: number, at: number) => {
    g.act(g.anna, { type: "ask-question", key }, at);
    g.act(g.bram, { type: "answer-question", key, answer: true }, at);
    return g.game.round!.offer?.cards.length ?? 0;
};
const questionsOf = (n: number) => ({
    type: "set-questions",
    questions: Array.from({ length: n }, (_, i) => radius(i + 1, i + 1)),
});
const DECK = Array.from({ length: 12 }, (_, i) => `bonus#${i + 2}`);

test("gratis vraag: de verstopper trekt niets, daarna weer gewoon", () => {
    const g = setup(["c-gratis#1"], DECK);
    g.act(g.anna, questionsOf(2), 1);
    play(g, "c-gratis#1");
    assert.equal(ask(g, 1, 32), 0);
    assert.equal(g.game.round!.freeQuestions, 0);
    assert.equal(ask(g, 2, 33), 2);
});

test("extra trekken: meer getrokken, even veel te houden, een aantal vragen lang", () => {
    const g = setup(["c-extra#1"], DECK);
    g.act(g.anna, questionsOf(3), 1);
    play(g, "c-extra#1");
    assert.equal(ask(g, 1, 32), 3);
    assert.equal(g.game.round!.offer!.keep, 1);
    g.act(
        g.bram,
        { type: "keep-cards", cards: [g.game.round!.offer!.cards[0]] },
        33,
    );
    assert.equal(ask(g, 2, 34), 3);
    g.act(
        g.bram,
        { type: "keep-cards", cards: [g.game.round!.offer!.cards[0]] },
        35,
    );
    assert.equal(ask(g, 3, 36), 2);
});

test("willekeurige categorie uit: de server loot, vraag erin wordt geweigerd", () => {
    const g = setup(["c-uit#1"], DECK);
    g.act(g.anna, questionsOf(1), 1);
    play(g, "c-uit#1");
    const curse = g.game.round!.curses[0];
    assert.ok(curse.disabledCategory);
    // Radius is de enige gevraagde categorie: uit = geweigerd, anders mag het.
    if (curse.disabledCategory === "radius") {
        fails(
            () => g.act(g.anna, { type: "ask-question", key: 1 }, 32),
            /categorie/,
        );
    } else {
        g.act(g.anna, { type: "ask-question", key: 1 }, 32);
        assert.ok(g.game.round!.curses[0].disabledCategory);
    }
    assert.equal(
        viewFor(g.game, g.anna).round!.curses[0].disabledCategory !== undefined,
        true,
    );
});

test("vragen uitsluiten: precies n, verschillende categorieën, daarna geweigerd", () => {
    const g = setup(["c-sluit#1", "geen-endgame#1"], DECK);
    g.act(g.anna, questionsOf(2), 1);
    const play2 = (excluded: string[]) =>
        g.act(g.bram, { type: "play-card", card: "c-sluit#1", excluded }, 31);
    fails(() => play2(["radius:1kilometers"]), /precies/);
    fails(
        () => play2(["radius:1kilometers", "radius:2kilometers"]),
        /verschillende/,
    );
    play2(["radius:1kilometers", "matching:zone:3"]);
    assert.deepEqual(g.game.round!.excludedSubjects, [
        "radius:1kilometers",
        "matching:zone:3",
    ]);
    fails(
        () => g.act(g.anna, { type: "ask-question", key: 1 }, 32),
        /mag niet/,
    );
    g.act(g.anna, { type: "ask-question", key: 2 }, 33);
    assert.deepEqual(viewFor(g.game, g.anna).round!.excludedSubjects.length, 2);
    // Zonder uitsluit-effect mogen er geen vragen meegestuurd worden.
    fails(
        () =>
            g.act(
                g.bram,
                {
                    type: "play-card",
                    card: "geen-endgame#1",
                    excluded: ["x:y"],
                },
                34,
            ),
        /sluit geen/,
    );
});
