import { isReachable, reachContext } from "../src/hiding-reach.ts";
import { zoneMeters } from "../src/endgame.ts";
import assert from "node:assert/strict";
import { test } from "node:test";

import { bonusMinutes } from "../src/round.ts";
import { updateEndgame, updateTimeTraps, withSpeed } from "../src/endgame.ts";
import { type Content, cardsFileSchema, rulesSchema } from "../src/content.ts";
import {
    addPlayer,
    applyAction,
    createGame,
    type Game,
    GameError,
    viewFor,
} from "../src/game.ts";

// Testkaarten: alleen effecten, verzonnen titels.
const cards = cardsFileSchema.parse({
    cards: [
        {
            id: "bonus",
            type: "time-bonus",
            title: "B",
            effect: { kind: "time-bonus", minutes: 10 },
        },
        { id: "veto", type: "powerup", title: "V", effect: { kind: "veto" } },
        {
            id: "random",
            type: "powerup",
            title: "R",
            effect: { kind: "randomize" },
        },
        {
            id: "dup",
            type: "powerup",
            title: "D",
            effect: { kind: "duplicate" },
        },
        { id: "move", type: "powerup", title: "M", effect: { kind: "move" } },
        {
            id: "pct10",
            type: "time-bonus",
            title: "P",
            effect: { kind: "time-bonus-percent", percent: 10 },
        },
        {
            id: "pct25",
            type: "time-bonus",
            title: "P2",
            effect: { kind: "time-bonus-percent", percent: 25 },
        },
        {
            id: "trap",
            type: "powerup",
            title: "T",
            effect: {
                kind: "time-trap",
                minutes: 5,
                growMinutes: 2,
                growEveryMinutes: 10,
                maxMinutes: 11,
            },
        },
        {
            id: "swap",
            type: "powerup",
            title: "S",
            effect: { kind: "discard-draw", discard: 1, draw: 2 },
        },
        {
            id: "bigger",
            type: "powerup",
            title: "E",
            effect: { kind: "expand-hand", extra: 1 },
        },
        {
            id: "grow",
            type: "powerup",
            title: "G",
            effect: { kind: "expand-hand", extra: 1, draw: 1 },
        },
        {
            id: "pause",
            type: "curse",
            title: "P",
            effect: {
                kind: "curse",
                durationMinutes: 10,
                blocksQuestions: true,
            },
            cost: { discard: 1 },
        },
        {
            id: "task",
            type: "curse",
            title: "T",
            effect: {
                kind: "curse",
                blocksQuestions: true,
                requiresCompletion: true,
            },
        },
    ],
}).cards;
const rules = rulesSchema.parse({
    hidingMinutes: 30,
    handLimit: 4,
    move: { minutes: 7 },
    hidingZone: { radius: 500, unit: "meters" },
    randomize: {
        radii: [
            { radius: 1, unit: "kilometers" },
            { radius: 2, unit: "kilometers" },
            { radius: 7, unit: "kilometers" },
        ],
    },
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
const setup = (
    hand: string[],
    deck = ["bonus#9", "move#9", "veto#9"],
    gameContent: Content = content,
    keepStart = false,
) => {
    let { game, player: host } = createGame("Host");
    const a = addPlayer(game, "Anna");
    const b = addPlayer(a.game, "Bram");
    game = b.game;
    const at = (minutes: number) => ({
        content: gameContent,
        now: T0 + minutes * MIN,
    });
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
    if (keepStart) {
        game = applyAction(
            game,
            host.id,
            { type: "set-option", option: "thermometerKeepStart", value: true },
            at(0),
        );
    }
    game = applyAction(game, host.id, { type: "start" }, at(0));
    game = { ...game, round: { ...game.round!, hand, deck } };
    let current: Game = game;
    return {
        anna: a.player.id,
        bram: b.player.id,
        get game() {
            return current;
        },
        set game(value: Game) {
            current = value;
        },
        act(who: string, action: object, minutes: number) {
            current = applyAction(current, who, action, at(minutes));
            return current;
        },
    };
};

test("tijdbonus speel je niet; kosten moeten precies betaald worden", () => {
    const g = setup(["bonus#1", "pause#1", "veto#1"]);
    fails(
        () => g.act(g.bram, { type: "play-card", card: "bonus#1" }, 1),
        /tijdbonus/,
    );
    fails(
        () =>
            g.act(
                g.anna,
                { type: "play-card", card: "pause#1", discard: ["veto#1"] },
                1,
            ),
        /verstopteam/,
    );
    fails(
        () => g.act(g.bram, { type: "play-card", card: "pause#1" }, 1),
        /precies 1/,
    );
    fails(
        () =>
            g.act(
                g.bram,
                { type: "play-card", card: "pause#1", discard: ["nope#1"] },
                1,
            ),
        /uit je hand/,
    );
    g.act(
        g.bram,
        { type: "play-card", card: "pause#1", discard: ["veto#1"] },
        1,
    );
    assert.deepEqual(g.game.round!.hand, ["bonus#1"]);
    assert.deepEqual(g.game.round!.discard, ["pause#1", "veto#1"]);
});

test("veto: open vraag vervalt zonder antwoord en zonder kaarten", () => {
    const g = setup(["veto#1"]);
    fails(
        () => g.act(g.bram, { type: "play-card", card: "veto#1" }, 1),
        /geen vraag open/,
    );
    g.act(g.anna, { type: "set-questions", questions: [radius(1)] }, 1);
    g.act(g.anna, { type: "ask-question", key: 1 }, 31);
    g.act(g.bram, { type: "play-card", card: "veto#1" }, 32);
    const round = g.game.round!;
    assert.equal(round.pendingKey, null);
    assert.equal(round.asked[0].vetoed, true);
    assert.equal(round.offer, null);
    // Zoekers zien dat de vraag geweigerd is, maar niet met welke kaart
    const seeker = viewFor(g.game, g.anna);
    assert.ok(seeker.round!.log.some((e) => e.kind === "veto"));
    assert.equal(
        seeker.round!.log.find((e) => e.kind === "play"),
        undefined,
    );
});

test("randomize: client-vraag wordt gecontroleerd, oorspronkelijke vraag telt niet", () => {
    const g = setup(["random#1"]);
    const matching = (k: number, type: string) => ({
        id: "matching",
        key: k,
        data: { type },
    });
    g.act(g.anna, { type: "set-questions", questions: [matching(1, "a")] }, 1);
    g.act(g.anna, { type: "ask-question", key: 1 }, 31);
    // Zelfde soort of onzin: geweigerd
    for (const question of [
        matching(1, "a"),
        { id: "matching", key: 1, data: {} },
        { id: "radius", key: 1, data: { radius: 1 } },
    ]) {
        fails(
            () =>
                g.act(
                    g.bram,
                    { type: "play-card", card: "random#1", question },
                    32,
                ),
            /vervangende vraag/,
        );
    }
    g.act(
        g.bram,
        { type: "play-card", card: "random#1", question: matching(1, "b") },
        33,
    );
    assert.equal((g.game.questions[0] as any).data.type, "b");
    const asked = g.game.round!.asked[0];
    assert.equal(g.game.round!.pendingKey, 1);
    assert.equal(asked.randomized, true);
    // Het origineel telt niet als gesteld; de nieuwe vraag wel
    assert.equal(asked.subject, "matching:b");
    // Antwoordtijd begint opnieuw
    assert.equal(asked.deadline, T0 + 33 * MIN + 5 * MIN);
});

test("randomize bij radius: server kiest een andere, nog niet gestelde straal", () => {
    // Elke straal behalve 7 is al gesteld of de huidige: alleen 7 blijft over
    const g = setup(["random#1", "random#2"], ["bonus#9", "move#9", "veto#9"]);
    g.act(
        g.anna,
        {
            type: "set-questions",
            questions: [radius(1, 1), radius(2, 2), radius(3, 3)],
        },
        1,
    );
    g.act(g.anna, { type: "ask-question", key: 2 }, 31);
    g.act(g.bram, { type: "answer-question", key: 2, answer: true }, 32);
    g.act(
        g.bram,
        { type: "keep-cards", cards: [g.game.round!.offer!.cards[0]] },
        32,
    );
    g.act(g.anna, { type: "ask-question", key: 1 }, 33);
    // De app mag zelf niets kiezen voor radius
    g.act(
        g.bram,
        {
            type: "play-card",
            card: "random#1",
            question: radius(1, 999),
        },
        34,
    );
    const q = g.game.questions.find((x: any) => x.key === 1) as any;
    assert.equal(q.data.radius, 7);
    assert.equal(
        g.game.round!.asked.find((a) => a.key === 1)!.subject,
        "radius:7kilometers",
    );
    // Het origineel (radius 1) kan opnieuw gesteld worden
    g.act(g.bram, { type: "answer-question", key: 1, answer: true }, 35);
});

test("randomize zonder andere ongestelde vraag in de categorie: geweigerd", () => {
    const rulesNoRadii = rulesSchema.parse({
        ...rules,
        randomize: { radii: [{ radius: 1, unit: "kilometers" }] },
    });
    const g = setup(["random#1"], undefined, {
        ...content,
        rules: rulesNoRadii,
    });
    g.act(g.anna, { type: "set-questions", questions: [radius(1, 1)] }, 1);
    g.act(g.anna, { type: "ask-question", key: 1 }, 31);
    fails(
        () => g.act(g.bram, { type: "play-card", card: "random#1" }, 32),
        /geen andere/,
    );
});

test("randomize bij thermometer: begint opnieuw met een andere afstand", () => {
    const rulesMenu = rulesSchema.parse({
        ...rules,
        questionMenu: {
            thermometer: [
                { distance: 2, unit: "kilometers" },
                { distance: 5, unit: "kilometers" },
            ],
        },
    });
    const g = setup(["random#1"], undefined, {
        ...content,
        rules: rulesMenu,
    });
    g.act(
        g.anna,
        {
            type: "set-questions",
            questions: [
                {
                    id: "thermometer",
                    key: 1,
                    data: {
                        latA: 51,
                        lngA: 5,
                        latB: 51.05,
                        lngB: 5,
                        startedAt: 1,
                        travelKm: 2,
                    },
                },
            ],
        },
        1,
    );
    g.act(g.anna, { type: "ask-question", key: 1 }, 31);
    g.act(g.bram, { type: "play-card", card: "random#1" }, 32);
    // De vraag staat weer open (niet gesteld), zonder start, met andere afstand.
    assert.equal(g.game.round!.pendingKey, null);
    assert.equal(g.game.round!.asked.length, 0);
    const data = (g.game.questions[0] as any).data;
    assert.equal(data.startedAt, undefined);
    assert.equal(data.travelKm, 5);
    assert.equal(data.latB, data.latA);
    // De zoekers kunnen hem opnieuw stellen.
    g.act(g.anna, { type: "ask-question", key: 1 }, 40);
    assert.equal(g.game.round!.pendingKey, 1);
});

test("randomize bij thermometer met 'startpunt behouden': start blijft staan", () => {
    const rulesMenu = rulesSchema.parse({
        ...rules,
        questionMenu: {
            thermometer: [
                { distance: 2, unit: "kilometers" },
                { distance: 5, unit: "kilometers" },
            ],
        },
    });
    const g = setup(
        ["random#1"],
        undefined,
        { ...content, rules: rulesMenu },
        true,
    );
    g.act(
        g.anna,
        {
            type: "set-questions",
            questions: [
                {
                    id: "thermometer",
                    key: 1,
                    data: {
                        latA: 51,
                        lngA: 5,
                        latB: 51.05,
                        lngB: 5,
                        startedAt: 1,
                        travelKm: 2,
                    },
                },
            ],
        },
        1,
    );
    g.act(g.anna, { type: "ask-question", key: 1 }, 31);
    g.act(g.bram, { type: "play-card", card: "random#1" }, 32);
    const data = (g.game.questions[0] as any).data;
    assert.equal(data.startedAt, 1);
    assert.equal(data.travelKm, 5);
    assert.equal(data.latB, 51.05);
    assert.equal(g.game.round!.asked.length, 0);
});

test("randomize bij thermometer: zonder andere afstand geweigerd, kaart blijft", () => {
    const g = setup(["random#1"]);
    g.act(
        g.anna,
        {
            type: "set-questions",
            questions: [
                {
                    id: "thermometer",
                    key: 1,
                    data: { latA: 51, lngA: 5, latB: 52, lngB: 5 },
                },
            ],
        },
        1,
    );
    g.act(g.anna, { type: "ask-question", key: 1 }, 31);
    fails(
        () => g.act(g.bram, { type: "play-card", card: "random#1" }, 32),
        /thermometerafstand/,
    );
    assert.equal(g.game.round!.hand.length, 1);
});

test("dupliceren maakt een kopie die als tijdbonus meetelt", () => {
    const g = setup(["dup#1", "bonus#1"]);
    fails(
        () => g.act(g.bram, { type: "play-card", card: "dup#1" }, 1),
        /dupliceren/,
    );
    g.act(g.bram, { type: "play-card", card: "dup#1", target: "bonus#1" }, 1);
    const hand = g.game.round!.hand;
    assert.equal(hand.length, 2);
    assert.ok(hand.every((c) => c.startsWith("bonus#")));
    // Gevonden: zoektijd 20 min + 2x 10 min bonus
    g.act(g.anna, { type: "claim-found" }, 50);
    g.act(g.bram, { type: "confirm-found" }, 51);
    const result = g.game.results[0];
    assert.equal(result.seekingMs, 20 * MIN);
    assert.equal(result.bonusMinutes, 20);
    assert.equal(result.scoreMs, 40 * MIN);
    // Na de ronde ziet iedereen de eindhand
    const seeker = viewFor(g.game, g.anna);
    assert.equal(seeker.results[0].finalHand.length, 2);
});

test("weggooien en trekken, met handlimiet; grotere hand", () => {
    const g = setup(["swap#1", "move#1", "bonus#1", "bigger#1"]);
    fails(
        () => g.act(g.bram, { type: "play-card", card: "swap#1" }, 1),
        /precies 1/,
    );
    // 4 - swap - 1 weg + 2 = 4: past precies
    g.act(
        g.bram,
        { type: "play-card", card: "swap#1", discard: ["move#1"] },
        1,
    );
    assert.deepEqual(g.game.round!.hand, [
        "bonus#1",
        "bigger#1",
        "bonus#9",
        "move#9",
    ]);
    g.act(g.bram, { type: "play-card", card: "bigger#1" }, 2);
    assert.equal(viewFor(g.game, g.bram).round!.handLimit, 5);
});

test("curse met looptijd blokkeert vragen tot hij afloopt", () => {
    const g = setup(["pause#1", "move#1"]);
    g.act(g.anna, { type: "set-questions", questions: [radius(1)] }, 1);
    g.act(
        g.bram,
        { type: "play-card", card: "pause#1", discard: ["move#1"] },
        30,
    );
    fails(() => g.act(g.anna, { type: "ask-question", key: 1 }, 35), /curse/);
    g.act(g.anna, { type: "ask-question", key: 1 }, 41);
    assert.equal(g.game.round!.pendingKey, 1);
});

test("opdracht-curse: zoekers melden klaar, verstoppers bevestigen", () => {
    const g = setup(["task#1"]);
    g.act(g.anna, { type: "set-questions", questions: [radius(1)] }, 1);
    g.act(g.bram, { type: "play-card", card: "task#1" }, 31);
    const curseId = g.game.round!.curses[0].id;
    fails(() => g.act(g.anna, { type: "ask-question", key: 1 }, 40), /curse/);
    fails(() => g.act(g.bram, { type: "curse-done", curseId }, 40), /zoekers/);
    g.act(g.anna, { type: "curse-done", curseId }, 40);
    g.act(g.bram, { type: "reject-curse", curseId }, 41);
    fails(() => g.act(g.anna, { type: "ask-question", key: 1 }, 42), /curse/);
    g.act(g.anna, { type: "curse-done", curseId }, 43);
    g.act(g.bram, { type: "confirm-curse", curseId }, 44);
    g.act(g.anna, { type: "ask-question", key: 1 }, 45);
    // Curse is voor iedereen zichtbaar
    const seeker = viewFor(g.game, g.anna);
    assert.equal(seeker.round!.curses[0].card.title, "T");
});

test("vaste verstopplek: alleen verstoppers, na de verstoptijd, verborgen voor zoekers", () => {
    const g = setup(["move#1"]);
    const stop = {
        type: "set-hider-stop",
        from: { lat: 51.1, lng: 5.2 },
        lat: 51.1,
        lng: 5.2,
        name: "Halte X",
    };
    fails(() => g.act(g.bram, stop, 10), /verstoptijd/);
    fails(() => g.act(g.anna, stop, 31), /verstopteam/);
    g.act(g.bram, stop, 31);
    fails(
        () => g.act(g.bram, { ...stop, name: "Andere" }, 32),
        /staat al vast/,
    );
    // Beide telefoons van het verstopteam zien hem, zoekers niet.
    assert.equal(
        viewFor(g.game, g.bram, T0 + 32 * MIN).round!.hiderStop!.name,
        "Halte X",
    );
    assert.equal(viewFor(g.game, g.anna, T0 + 32 * MIN).round!.hiderStop, null);
});

test("vastzetten buiten het verstopgebied wordt geweigerd", () => {
    const g = setup([]);
    const radiusM = zoneMeters(g.game)!;
    assert.ok(radiusM > 0);
    const far = {
        type: "set-hider-stop",
        // ruim buiten de straal (1 graad breedte is ~111 km)
        from: { lat: 52.1, lng: 5.2 },
        lat: 51.1,
        lng: 5.2,
        name: "Halte X",
    };
    fails(() => g.act(g.bram, far, 31), /buiten het verstopgebied/);
    assert.equal(g.game.round!.hiderStop, null);
    // Net binnen de straal (een straal, geen diameter) lukt wel.
    const degrees = (radiusM * 0.9) / 111_000;
    g.act(g.bram, { ...far, from: { lat: 51.1 + degrees, lng: 5.2 } }, 32);
    assert.equal(g.game.round!.hiderStop!.name, "Halte X");
});

const stopX = {
    type: "set-hider-stop",
    from: { lat: 51.1, lng: 5.2 },
    lat: 51.1,
    lng: 5.2,
    name: "Halte X",
};

test("move: hand weg, klok loopt, zoekers geblokkeerd, oude halte zichtbaar", () => {
    const g = setup(["move#1", "bonus#1", "veto#1"]);
    g.act(g.bram, stopX, 31);
    g.act(g.bram, { type: "play-card", card: "move#1" }, 32);
    const round = g.game.round!;
    assert.equal(round.hiderStop, null);
    assert.deepEqual(round.hand, []);
    assert.ok(
        ["move#1", "bonus#1", "veto#1"].every((c) => round.discard.includes(c)),
    );
    // Zoekers zien de oorspronkelijke halte, maar niet de hand die weggegooid is
    const seeker = viewFor(g.game, g.anna, T0 + 33 * MIN);
    assert.equal(seeker.round!.moves[0].from!.name, "Halte X");
    assert.equal(seeker.round!.moves[0].endsAt, T0 + 39 * MIN);
    assert.equal(
        seeker.round!.log.find((e) => e.kind === "play"),
        undefined,
    );
    assert.ok(seeker.round!.log.some((e) => e.kind === "move"));
    // Tijdens de klok: geen vragen
    g.act(g.anna, { type: "set-questions", questions: [radius(1)] }, 33);
    fails(
        () => g.act(g.anna, { type: "ask-question", key: 1 }, 35),
        /verhuizen/,
    );
    // Na de klok nog steeds niet zolang er geen nieuwe halte is
    fails(
        () => g.act(g.anna, { type: "ask-question", key: 1 }, 40),
        /nieuwe halte/,
    );
    g.act(g.bram, { ...stopX, name: "Halte Y" }, 41);
    g.act(g.anna, { type: "ask-question", key: 1 }, 42);
    assert.equal(g.game.round!.pendingKey, 1);
});

test("move: verstoptijd (score) staat stil tijdens de klok", () => {
    const g = setup(["move#1"]);
    g.act(g.bram, { type: "play-card", card: "move#1" }, 32);
    g.act(g.bram, stopX, 33);
    g.act(g.anna, { type: "claim-found" }, 50);
    g.act(g.bram, { type: "confirm-found" }, 51);
    // 50 - 30 minuten zoeken, min 7 minuten move-klok
    assert.equal(g.game.results[0].seekingMs, 13 * MIN);
    assert.equal(g.game.results[0].pausedMs, 7 * MIN);
});

test("move: niet in de endgame, niet met open vraag, niet zonder move-tijd", () => {
    const g = setup(["move#1"]);
    g.act(g.anna, { type: "set-questions", questions: [radius(1)] }, 1);
    g.act(g.anna, { type: "ask-question", key: 1 }, 31);
    fails(
        () => g.act(g.bram, { type: "play-card", card: "move#1" }, 32),
        /openstaande vraag/,
    );
    g.act(g.bram, { type: "answer-question", key: 1, answer: true }, 32);
    g.act(
        g.bram,
        { type: "keep-cards", cards: [g.game.round!.offer!.cards[0]] },
        32,
    );
    // Endgame: zoeker komt binnen het verstopgebied (straal rond de vaste halte)
    g.act(g.bram, stopX, 33);
    const positions = new Map([
        [g.anna, { lat: 51.1, lng: 5.2, at: T0 + 34 * MIN }],
    ]);
    const started = updateEndgame(g.game, positions, T0 + 34 * MIN);
    assert.ok(started);
    assert.equal(started.round!.endgameAt, T0 + 34 * MIN);
    // Niets veranderd: geen nieuwe stand
    assert.equal(updateEndgame(started, positions, T0 + 34 * MIN), null);
    fails(
        () =>
            applyAction(
                started,
                g.bram,
                { type: "play-card", card: "move#1" },
                { content, now: T0 + 35 * MIN },
            ),
        /endgame/,
    );
    const noMove = setup(["move#1"], undefined, {
        ...content,
        rules: { ...rules, move: undefined } as typeof rules,
    });
    fails(
        () =>
            noMove.act(noMove.bram, { type: "play-card", card: "move#1" }, 32),
        /move-tijd/,
    );
});

test("confirm-found gebruikt de vaste plek voor de tijdlijn en toont hem aan zoekers", () => {
    const g = setup([]);
    g.act(
        g.bram,
        {
            type: "set-hider-stop",
            from: { lat: 51.1, lng: 5.2 },
            lat: 51.1,
            lng: 5.2,
            name: "Halte X",
        },
        31,
    );
    g.act(g.anna, { type: "claim-found" }, 40);
    g.act(g.bram, { type: "confirm-found", location: { lat: 1, lng: 2 } }, 41);
    assert.deepEqual(g.game.results[0].hiderLocation, { lat: 51.1, lng: 5.2 });
    assert.equal(
        viewFor(g.game, g.anna, T0 + 42 * MIN).round!.hiderStop!.name,
        "Halte X",
    );
});

test("tijdbonus per spelgrootte telt de waarde van de gekozen grootte", () => {
    const content = {
        rules: {} as never,
        cards: cardsFileSchema.parse({
            cards: [
                {
                    id: "bonus",
                    type: "time-bonus",
                    title: "B",
                    effect: {
                        kind: "time-bonus",
                        minutes: { small: 2, medium: 5, large: 9 },
                    },
                },
            ],
        }).cards,
    };
    assert.equal(bonusMinutes(content, ["bonus#1", "bonus#2"], "small"), 4);
    assert.equal(bonusMinutes(content, ["bonus#1"], "large"), 9);
});

test("ongespeelde kopie-kaart verdubbelt aan het eind de hoogste tijdbonus", () => {
    const content = {
        rules: {} as never,
        cards: cardsFileSchema.parse({
            cards: [
                {
                    id: "small",
                    type: "time-bonus",
                    title: "B1",
                    effect: { kind: "time-bonus", minutes: 3 },
                },
                {
                    id: "big",
                    type: "time-bonus",
                    title: "B2",
                    effect: {
                        kind: "time-bonus",
                        minutes: { small: 5, medium: 8, large: 12 },
                    },
                },
                {
                    id: "dup",
                    type: "powerup",
                    title: "D",
                    effect: { kind: "duplicate" },
                },
                {
                    id: "dear",
                    type: "powerup",
                    title: "D2",
                    effect: { kind: "duplicate" },
                    cost: { discard: 1 },
                },
            ],
        }).cards,
    };
    // 3 + 8 + kopie van 8
    assert.equal(
        bonusMinutes(content, ["small#1", "big#1", "dup#1"], "medium"),
        19,
    );
    // Twee kopieën: allebei de hoogste
    assert.equal(
        bonusMinutes(content, ["big#1", "dup#1", "dup#2"], "large"),
        36,
    );
    // Zonder tijdbonus in de hand levert een kopie niets op
    assert.equal(bonusMinutes(content, ["dup#1"], "small"), 0);
    // Een kopie met weggooikosten telt niet vanzelf mee
    assert.equal(bonusMinutes(content, ["small#1", "dear#1"], "small"), 3);
});

test("kopie-kaart nog in de hand bij gevonden telt als tijdbonus", () => {
    const g = setup(["dup#1", "bonus#1"]);
    g.act(g.anna, { type: "claim-found" }, 50);
    g.act(g.bram, { type: "confirm-found" }, 51);
    assert.equal(g.game.results[0].bonusMinutes, 20);
});

/** Spel met een te laat of op tijd beantwoorde vraag; zoekers vinden na 50 min. */
const lateRound = (answerAt: number, lateAnswer?: object) => {
    const custom: Content = lateAnswer
        ? { ...content, rules: { ...rules, lateAnswer } as typeof rules }
        : content;
    const g = setup([], ["bonus#9", "move#9", "veto#9"], custom);
    g.act(g.anna, { type: "set-questions", questions: [radius(1, 1)] }, 1);
    // Verstoptijd 30 min, antwoordtijd 5 min: deadline op minuut 36.
    g.act(g.anna, { type: "ask-question", key: 1 }, 31);
    g.act(g.bram, { type: "answer-question", key: 1, answer: true }, answerAt);
    g.act(g.anna, { type: "claim-found" }, 50);
    g.act(g.bram, { type: "confirm-found" }, 51);
    return g;
};

test("te laat antwoord: verstoptijd staat stil en geen kaarten", () => {
    const g = lateRound(41);
    assert.equal(g.game.round!.asked[0].late, true);
    assert.equal(g.game.round!.offer, null);
    assert.equal(g.game.round!.deck.length, 3);
    const result = g.game.results[0];
    // 20 min zoeken, waarvan 5 min (36 tot 41) stil.
    assert.equal(result.pausedMs, 5 * MIN);
    assert.equal(result.seekingMs, 15 * MIN);
});

test("antwoord op tijd: kaarten en volle zoektijd", () => {
    const g = lateRound(33);
    assert.equal(g.game.round!.asked[0].late, false);
    assert.equal(g.game.round!.deck.length, 1);
    assert.equal(g.game.results[0].pausedMs, 0);
    assert.equal(g.game.results[0].seekingMs, 20 * MIN);
});

test("te laat antwoord: pauze en kaarten zijn apart uit te zetten", () => {
    const noPause = lateRound(41, { pauseHiderTime: false, noCards: true });
    assert.equal(noPause.game.results[0].seekingMs, 20 * MIN);
    assert.equal(noPause.game.round!.offer, null);
    const noCardRule = lateRound(41, { pauseHiderTime: true, noCards: false });
    assert.equal(noCardRule.game.results[0].seekingMs, 15 * MIN);
});

test("zonder lateAnswer in rules.json gelden de standaardregels", () => {
    const parsed = rulesSchema.parse({
        hidingMinutes: 30,
        handLimit: 4,
        categories: rules.categories,
    });
    assert.deepEqual(parsed.lateAnswer, {
        pauseHiderTime: true,
        noCards: true,
    });
});

test("onbeantwoorde te late vraag telt tot 'gevonden' als pauze", () => {
    const g = setup([]);
    g.act(g.anna, { type: "set-questions", questions: [radius(1, 1)] }, 1);
    g.act(g.anna, { type: "ask-question", key: 1 }, 31);
    g.act(g.anna, { type: "claim-found" }, 50);
    g.act(g.bram, { type: "confirm-found" }, 51);
    // Deadline 36 tot gevonden 50: 14 min stil van 20 min zoeken.
    assert.equal(g.game.results[0].seekingMs, 6 * MIN);
});

test("zoekers zien de endgame niet, verstoppers wel", () => {
    const g = setup([]);
    g.act(g.bram, stopX, 31);
    const positions = new Map([
        [g.anna, { lat: 51.1, lng: 5.2, at: T0 + 34 * MIN }],
    ]);
    const started = updateEndgame(g.game, positions, T0 + 34 * MIN)!;
    const seeker = viewFor(started, g.anna, T0 + 34 * MIN);
    const hider = viewFor(started, g.bram, T0 + 34 * MIN);
    assert.equal(seeker.round!.endgameAt, null);
    assert.ok(!seeker.round!.log.some((e) => e.kind.startsWith("endgame")));
    assert.equal(hider.round!.endgameAt, T0 + 34 * MIN);
    assert.ok(hider.round!.log.some((e) => e.kind === "endgame"));
});

test("uitbreiden met trekken: limiet +1 (stapelbaar) en meteen een kaart erbij", () => {
    // Handlimiet 4: een volle hand van 4 kaarten, waarvan 2 uitbreidingen
    const g = setup(["grow#1", "grow#2", "bonus#1", "bonus#2"]);
    g.act(g.bram, { type: "play-card", card: "grow#1" }, 31);
    let round = g.game.round!;
    assert.equal(round.handLimitBonus, 1);
    assert.equal(round.hand.length, 4);
    assert.ok(round.hand.includes("bonus#9"));
    assert.equal(round.deck.includes("bonus#9"), false);
    assert.equal(round.log.at(-1)!.kind, "draw");
    // Stapelbaar: de tweede maakt de limiet 6 (hand blijft binnen de limiet)
    g.act(g.bram, { type: "play-card", card: "grow#2" }, 32);
    round = g.game.round!;
    assert.equal(round.handLimitBonus, 2);
    assert.equal(round.hand.length, 4);
    assert.equal(viewFor(g.game, g.bram).round!.handLimit, 6);
});

test("uitbreiden zonder trekken (oude kaart) blijft werken", () => {
    const g = setup(["bigger#1"]);
    g.act(g.bram, { type: "play-card", card: "bigger#1" }, 31);
    assert.equal(g.game.round!.handLimitBonus, 1);
    assert.equal(g.game.round!.hand.length, 0);
});

// ---------- Vragenmenu: vaste vragen uit rules.json ----------

const menuRules = rulesSchema.parse({
    ...rules,
    randomize: undefined,
    categories: {
        ...rules.categories,
        photo: { draw: 1, keep: 1, answerMinutes: 10 },
    },
    questionMenu: {
        radius: [
            { radius: 3, unit: "kilometers" },
            { radius: 4, unit: "kilometers" },
        ],
        photo: [
            { id: "boom", text: "Een boom" },
            { id: "brug", text: "Een brug", answerMinutes: 20 },
        ],
    },
});
const menuContent: Content = { ...content, rules: menuRules };

test("vragenmenu: vaste foto-vraag stellen, niet twee keer per ronde", () => {
    const g = setup(["random#1"], undefined, menuContent);
    fails(
        () => g.act(g.anna, { type: "ask-photo", question: "nope" }, 31),
        /Onbekende foto-vraag/,
    );
    fails(
        () =>
            g.act(
                g.anna,
                { type: "ask-photo", question: "boom", text: "x" },
                31,
            ),
        /Kies een foto-vraag of typ er een/,
    );
    g.act(g.anna, { type: "ask-photo", question: "brug" }, 31);
    const asked = g.game.round!.asked[0];
    assert.equal(asked.text, "Een brug");
    assert.equal(asked.subject, "photo:brug");
    // Eigen antwoordtijd van de vraag
    assert.equal(asked.deadline, T0 + (31 + 20) * MIN);
    // Randomize kiest de andere vaste foto-vraag
    g.act(g.bram, { type: "play-card", card: "random#1" }, 32);
    const randomized = g.game.round!.asked[0];
    assert.equal(randomized.subject, "photo:boom");
    assert.equal(randomized.text, "Een boom");
    assert.equal(randomized.deadline, T0 + (32 + 10) * MIN);
    assert.equal(randomized.randomized, true);
});

test("foto-vraag met willekeurige plek: geloot, alleen zichtbaar voor de verstoppers", () => {
    const spotRules = rulesSchema.parse({
        ...menuRules,
        questionMenu: {
            photo: [
                {
                    id: "plek",
                    text: "Een plek",
                    randomSpot: { max: 3, unit: "meters" },
                },
                {
                    id: "voet",
                    text: "Nog een plek",
                    randomSpot: {
                        max: { small: 1, medium: 2, large: 4 },
                        unit: "feet",
                    },
                },
                { id: "gewoon", text: "Gewoon" },
            ],
        },
    });
    for (let i = 0; i < 30; i++) {
        const g = setup(["random#1"], undefined, {
            ...content,
            rules: spotRules,
        });
        g.act(g.anna, { type: "ask-photo", question: "plek" }, 31);
        const spot = g.game.round!.asked[0].spot!;
        assert.ok(spot.direction >= 1 && spot.direction <= 8);
        assert.ok(spot.facing >= 1 && spot.facing <= 8);
        assert.ok(spot.steps >= 0 && spot.steps <= 3);
        assert.equal(spot.meters, spot.steps * 100);
        assert.equal(
            viewFor(g.game, g.bram).round!.asked[0].spot?.direction,
            spot.direction,
        );
        assert.equal(
            (viewFor(g.game, g.anna).round!.asked[0] as any).spot,
            undefined,
        );
    }
    // Vraag zonder plek heeft er geen; randomize loot een nieuwe plek of wist hem
    const g = setup(["random#1"], undefined, { ...content, rules: spotRules });
    g.act(g.anna, { type: "ask-photo", question: "gewoon" }, 31);
    assert.equal(g.game.round!.asked[0].spot, undefined);
    g.act(g.bram, { type: "play-card", card: "random#1" }, 32);
    const q = g.game.round!.asked[0];
    assert.notEqual(q.subject, "photo:gewoon");
    assert.ok(q.spot);
    assert.equal(
        q.spot.meters,
        Math.round(q.spot.steps * 100 * (q.spot.unit === "feet" ? 0.3048 : 1)),
    );
});

test("vragenmenu: dezelfde foto-vraag mag nog een keer", () => {
    const g = setup([], undefined, menuContent);
    g.act(g.anna, { type: "ask-photo", question: "boom" }, 31);
    // Antwoord buiten de actie om afronden (foto-upload loopt via HTTP)
    const round = g.game.round!;
    (g as any).game.round.pendingKey = null;
    round.asked[0].answeredAt = T0 + 32 * MIN;
    g.act(g.anna, { type: "ask-photo", question: "boom" }, 33);
    assert.equal(g.game.round!.asked.length, 2);
    g.game.round!.asked[1].answeredAt = T0 + 34 * MIN;
    (g as any).game.round.pendingKey = null;
    // Zelf typen mag standaard
    g.act(g.anna, { type: "ask-photo", text: "Een paal" }, 35);
});

test("vragenmenu: zelf typen uit, en foto-vragen vragen de foto-categorie", () => {
    const noCustom = rulesSchema.parse({
        ...menuRules,
        questionMenu: { ...menuRules.questionMenu, customPhoto: false },
    });
    const g = setup([], undefined, { ...content, rules: noCustom });
    fails(
        () => g.act(g.anna, { type: "ask-photo", text: "Een paal" }, 31),
        /staat uit/,
    );
    assert.equal(
        rulesSchema.safeParse({
            ...rules,
            questionMenu: { photo: [{ id: "a", text: "A" }] },
        }).success,
        false,
    );
    // Zonder foto-categorie: duidelijke melding
    const plain = setup([]);
    fails(
        () => plain.act(plain.anna, { type: "ask-photo", text: "x" }, 31),
        /niet in de regels/,
    );
});

test("vragenmenu: randomize bij radius valt terug op de stralen uit het menu", () => {
    const g = setup(["random#1"], undefined, menuContent);
    g.act(g.anna, { type: "set-questions", questions: [radius(1, 3)] }, 1);
    g.act(g.anna, { type: "ask-question", key: 1 }, 31);
    g.act(g.bram, { type: "play-card", card: "random#1" }, 32);
    const q = g.game.questions.find((x: any) => x.key === 1) as any;
    assert.equal(q.data.radius, 4);
});

test("move: het getal {move} van de kaart gaat voor rules.json", () => {
    const withVar = {
        ...content,
        cards: content.cards.map((c) =>
            c.id === "move"
                ? {
                      ...c,
                      variables: { move: { small: 3, medium: 3, large: 3 } },
                  }
                : c,
        ),
        rules: { ...rules, move: undefined } as typeof rules,
    };
    const g = setup(["move#1"], undefined, withVar);
    g.act(g.bram, { type: "play-card", card: "move#1" }, 32);
    const m = g.game.round!.moves[0];
    assert.equal(m.endsAt - m.at, 3 * MIN);
});

test("bewijs van de zoekers kan alleen bij een curse met opdracht", () => {
    const card = (requiresCompletion: boolean) => ({
        cards: [
            {
                id: "c",
                type: "curse",
                title: "C",
                effect: {
                    kind: "curse",
                    requiresCompletion,
                    completionProof: "video",
                },
            },
        ],
    });
    assert.equal(cardsFileSchema.safeParse(card(false)).success, false);
    assert.equal(cardsFileSchema.safeParse(card(true)).success, true);
});

const trapAt = (extra: object = {}) => ({
    type: "play-card",
    card: "trap#1",
    station: {
        lat: 51.1,
        lng: 5.2,
        name: "Halte T",
        from: { lat: 51.1, lng: 5.2 },
        ...extra,
    },
});
const seekerAt = (
    g: ReturnType<typeof setup>,
    lat: number,
    minute: number,
    speedKmh = 40,
) => new Map([[g.anna, { lat, lng: 5.2, at: T0 + minute * MIN, speedKmh }]]);

test("time trap: alleen op een halte in het verstopgebied, één per halte, geheim voor zoekers", () => {
    const g = setup(["trap#1", "trap#2"]);
    fails(
        () => g.act(g.bram, { type: "play-card", card: "trap#1" }, 31),
        /Kies de halte/,
    );
    fails(
        () => g.act(g.bram, trapAt({ from: { lat: 51.2, lng: 5.2 } }), 31),
        /buiten het verstopgebied/,
    );
    g.act(g.bram, trapAt(), 31);
    assert.equal(g.game.round!.timeTraps.length, 1);
    assert.deepEqual(g.game.round!.hand, ["trap#2"]);
    fails(
        () => g.act(g.bram, { ...trapAt(), card: "trap#2" }, 32),
        /al een time trap/,
    );
    const seeker = viewFor(g.game, g.anna, T0 + 33 * MIN);
    assert.equal(seeker.round!.timeTraps.length, 0);
    assert.ok(!seeker.round!.log.some((e) => e.kind.startsWith("time-trap")));
    assert.equal(
        viewFor(g.game, g.bram, T0 + 33 * MIN).round!.timeTraps.length,
        1,
    );
});

test("time trap: waarde groeit met de tijd, heeft een maximum en telt mee in de score", () => {
    const g = setup(["trap#1"]);
    g.act(g.bram, trapAt(), 31);
    // Ver weg: er gebeurt niets.
    assert.equal(
        updateTimeTraps(g.game, seekerAt(g, 51.2, 40), T0 + 40 * MIN),
        null,
    );
    // 25 minuten na het leggen: twee volle stappen van 10 minuten.
    const hit = updateTimeTraps(g.game, seekerAt(g, 51.1, 56), T0 + 56 * MIN)!;
    assert.equal(hit.round!.timeTraps[0].minutes, 9);
    assert.ok(hit.round!.log.some((e) => e.kind === "time-trap-triggered"));
    // De zoekers zien nu wel dat hij afging.
    const seeker = viewFor(hit, g.anna, T0 + 57 * MIN);
    assert.equal(seeker.round!.timeTraps[0].minutes, 9);
    // Afgegaan is afgegaan: niet nog een keer.
    assert.equal(
        updateTimeTraps(hit, seekerAt(g, 51.1, 58), T0 + 58 * MIN),
        null,
    );
    const done = { ...g, game: hit };
    done.game = applyAction(
        done.game,
        g.anna,
        { type: "claim-found" },
        { content, now: T0 + 60 * MIN },
    );
    done.game = applyAction(
        done.game,
        g.bram,
        { type: "confirm-found" },
        { content, now: T0 + 61 * MIN },
    );
    assert.equal(done.game.results[0].bonusMinutes, 9);
    assert.equal(done.game.results[0].scoreMs, 30 * MIN + 9 * MIN);
});

test("time trap: maximum en handmatig melden door de verstoppers", () => {
    const g = setup(["trap#1"]);
    g.act(g.bram, trapAt(), 31);
    const id = g.game.round!.timeTraps[0].id;
    fails(
        () => g.act(g.anna, { type: "time-trap-trigger", trapId: id }, 40),
        /verstopteam/i,
    );
    g.act(g.bram, { type: "time-trap-trigger", trapId: id }, 120);
    // 89 minuten: 8 stappen = 5 + 16, begrensd op 11.
    assert.equal(g.game.round!.timeTraps[0].minutes, 11);
    fails(
        () => g.act(g.bram, { type: "time-trap-trigger", trapId: id }, 121),
        /al afgegaan/,
    );
});

test("percentage-tijdbonus: hoogste telt, stapelt niet, zonder andere bonussen", () => {
    const g = setup(["pct10#1", "pct25#1", "bonus#1"]);
    fails(
        () => g.act(g.bram, { type: "play-card", card: "pct25#1" }, 31),
        /speel je niet/,
    );
    g.act(g.anna, { type: "claim-found" }, 70);
    g.act(g.bram, { type: "confirm-found" }, 71);
    // 40 minuten zoeken: 25% = 10 min, plus 10 min vaste bonus; niet 10+25%.
    assert.equal(g.game.results[0].bonusMinutes, 20);
    assert.equal(g.game.results[0].scoreMs, 60 * MIN);
});

test("time trap: lopen langs de halte laat hem niet afgaan, vervoer wel", () => {
    const g = setup(["trap#1"]);
    g.act(g.bram, trapAt(), 31);
    // Wandelsnelheid (5 km/u) of onbekende snelheid: niets.
    assert.equal(
        updateTimeTraps(g.game, seekerAt(g, 51.1, 40, 5), T0 + 40 * MIN),
        null,
    );
    const unknown = new Map([
        [g.anna, { lat: 51.1, lng: 5.2, at: T0 + 40 * MIN }],
    ]);
    assert.equal(updateTimeTraps(g.game, unknown, T0 + 40 * MIN), null);
    assert.ok(
        updateTimeTraps(g.game, seekerAt(g, 51.1, 40, 30), T0 + 40 * MIN),
    );
    // Snelheid uit twee posities: 1 km in 60 s = 60 km/u.
    const prev = { lat: 51.1, lng: 5.2, at: 0 };
    const fast = withSpeed(prev, { lat: 51.109, lng: 5.2, at: 60_000 });
    assert.ok(fast.speedKmh! > 55 && fast.speedKmh! < 65);
    // Te lange pauze tussen posities: geen snelheid.
    assert.equal(
        withSpeed(prev, { lat: 51.109, lng: 5.2, at: 600_000 }).speedKmh,
        undefined,
    );
});

test("time trap: onterecht afgaan melden en terugdraaien", () => {
    const g = setup(["trap#1"]);
    g.act(g.bram, trapAt(), 31);
    const id = g.game.round!.timeTraps[0].id;
    fails(
        () => g.act(g.anna, { type: "time-trap-dispute", trapId: id }, 40),
        /niet afgegaan/,
    );
    g.act(g.bram, { type: "time-trap-trigger", trapId: id }, 45);
    fails(
        () => g.act(g.bram, { type: "time-trap-dispute", trapId: id }, 46),
        /zoekers/,
    );
    g.act(g.anna, { type: "time-trap-dispute", trapId: id }, 46);
    assert.ok(g.game.round!.timeTraps[0].disputedAt);
    fails(
        () => g.act(g.anna, { type: "time-trap-revert", trapId: id }, 47),
        /verstopteam/i,
    );
    // De verstoppers kunnen de melding ook afwijzen: de val blijft afgegaan.
    g.act(g.bram, { type: "time-trap-reject", trapId: id }, 46);
    assert.equal(g.game.round!.timeTraps[0].disputedAt, null);
    assert.ok(g.game.round!.timeTraps[0].triggeredAt);
    fails(
        () => g.act(g.bram, { type: "time-trap-reject", trapId: id }, 46),
        /geen melding/,
    );
    g.act(g.anna, { type: "time-trap-dispute", trapId: id }, 46);
    g.act(g.bram, { type: "time-trap-revert", trapId: id }, 47);
    const trap = g.game.round!.timeTraps[0];
    assert.equal(trap.triggeredAt, null);
    assert.equal(trap.minutes, null);
    // De val is weer verborgen voor de zoekers en telt niet mee.
    assert.equal(
        viewFor(g.game, g.anna, T0 + 48 * MIN).round!.timeTraps.length,
        0,
    );
    // Een zoeker die er nog staat laat hem niet meteen weer afgaan.
    assert.equal(
        updateTimeTraps(g.game, seekerAt(g, 51.1, 48), T0 + 48 * MIN),
        null,
    );
    assert.ok(updateTimeTraps(g.game, seekerAt(g, 51.1, 53), T0 + 53 * MIN));
});

test("move: eerder gestelde vragen vervallen, dubbel trekken begint opnieuw", () => {
    const g = setup(["move#1"], ["bonus#9", "veto#9", "bonus#8", "veto#8"]);
    g.act(g.bram, stopX, 31);
    g.act(g.anna, { type: "set-questions", questions: [radius(1)] }, 32);
    g.act(g.anna, { type: "ask-question", key: 1 }, 32);
    g.act(g.bram, { type: "answer-question", key: 1, answer: true }, 33);
    g.act(
        g.bram,
        { type: "keep-cards", cards: [g.game.round!.offer!.cards[0]] },
        33,
    );
    g.act(g.bram, { type: "play-card", card: "move#1" }, 34);
    // De vraag is weg uit de lijst, maar staat nog in het logboek.
    assert.deepEqual(g.game.questions, []);
    assert.equal(g.game.round!.asked.length, 1);
    assert.equal(g.game.round!.asked[0].expired, true);
    assert.equal(g.game.round!.moves[0].questions!.length, 1);
    // Een telefoon met de oude lijst brengt hem niet terug.
    g.act(g.anna, { type: "set-questions", questions: [radius(1)] }, 36);
    assert.deepEqual(g.game.questions, []);
    // Zoekers zien in hun overzicht geen archief.
    const seeker = viewFor(g.game, g.anna, T0 + 36 * MIN);
    assert.equal((seeker.round!.moves[0] as any).questions, undefined);
    // Nieuwe halte; dezelfde vraag opnieuw telt als nieuw (niet dubbel).
    g.act(g.bram, stopX, 42);
    g.act(g.anna, { type: "set-questions", questions: [radius(2)] }, 43);
    g.act(g.anna, { type: "ask-question", key: 2 }, 43);
    g.act(g.bram, { type: "answer-question", key: 2, answer: true }, 44);
    assert.equal(g.game.round!.offer!.cards.length, 2);
});

test("verstoppen volgens de dienstregeling: startplek en bereikbaarheid", () => {
    const g = setup([]);
    const start = { type: "set-hider-start", lat: 51.1, lng: 5.2 };
    // Regel uit: de startplek wordt genegeerd.
    g.act(g.bram, start, 1);
    assert.equal(g.game.round!.hiderStart, null);

    const on = { ...g.game, options: { ...g.game.options, hidingReach: true } };
    const round = { ...on.round!, startedAt: T0, hidingEndsAt: T0 + 30 * MIN };
    // Context zonder startplek: nog onbekend.
    assert.deepEqual(reachContext({ ...on, round }), {
        context: null,
        missingStart: true,
    });
    // Uit: geen context.
    assert.equal(reachContext({ ...g.game, round }).context, null);

    const withStart = {
        ...on,
        round: { ...round, hiderStart: { lat: 51.1, lng: 5.2 } },
    };
    const { context } = reachContext(withStart);
    assert.equal(context!.minutes, 30);
    assert.equal(context!.at, T0);

    // Na een move telt de halte waar je vandaan ging en de move-tijd.
    const moved = {
        ...withStart,
        round: {
            ...withStart.round,
            moves: [
                {
                    at: T0 + 40 * MIN,
                    endsAt: T0 + 60 * MIN,
                    from: { lat: 51.5, lng: 5.5, name: "A" },
                },
            ],
        },
    };
    const afterMove = reachContext(moved).context!;
    assert.deepEqual(afterMove.from, { lat: 51.5, lng: 5.5 });
    assert.equal(afterMove.minutes, 20);

    const stops = [
        { name: "Dichtbij", lat: 51.2, lon: 5.3, minutes: 12 },
        { name: "Verder", lat: 51.4, lon: 5.4, minutes: 29 },
    ];
    assert.ok(isReachable(stops, { lat: 51.2005, lng: 5.3005 }));
    assert.ok(!isReachable(stops, { lat: 51.3, lng: 5.35 }));
});

test("startplek van de verstopper: alleen verstoppers, alleen in de verstoptijd, eerste telt", () => {
    const g = setup([]);
    g.game = {
        ...g.game,
        options: { ...g.game.options, hidingReach: true },
    };
    const start = (lat: number) => ({ type: "set-hider-start", lat, lng: 5.2 });
    fails(() => g.act(g.anna, start(51.1), 1), /verstopteam/);
    g.act(g.bram, start(51.1), 1);
    assert.deepEqual(g.game.round!.hiderStart, { lat: 51.1, lng: 5.2 });
    g.act(g.bram, start(52.2), 2);
    assert.equal(g.game.round!.hiderStart!.lat, 51.1);
    // Zoekers zien de startplek niet.
    assert.equal(viewFor(g.game, g.anna, T0 + 3 * MIN).round!.hiderStart, null);
    assert.deepEqual(viewFor(g.game, g.bram, T0 + 3 * MIN).round!.hiderStart, {
        lat: 51.1,
        lng: 5.2,
    });
});
