import assert from "node:assert/strict";
import { test } from "node:test";

import { type Content, cardsFileSchema, rulesSchema } from "../src/content.ts";
import {
    addPlayer,
    applyAction,
    createGame,
    type Game,
    GameError,
    viewFor,
} from "../src/game.ts";

// Verzonnen kaarten: alleen mechanieken, geen officiële inhoud.
const curse = (id: string, effect: object, extra: object = {}) => ({
    id,
    type: "curse",
    title: id,
    effect: { kind: "curse", ...effect },
    ...extra,
});
const bonus = (id: string, minutes: number) => ({
    id,
    type: "time-bonus",
    title: id,
    effect: { kind: "time-bonus", minutes },
});
const cards = cardsFileSchema.parse({
    cards: [
        bonus("b3", 3),
        bonus("b4", 4),
        { id: "move", type: "powerup", title: "m", effect: { kind: "move" } },
        curse("ban-nee", { banAfterNo: 20 }),
        curse(
            "gok",
            { resolution: { failBanMinutes: 30, failDraw: 2, failKeep: 2 } },
            { castingCost: { kind: "discard-cards", count: 1 } },
        ),
        curse(
            "geheim",
            { secretQuestion: { minutes: 15 } },
            { castingCost: { kind: "questions-answered", min: 1 } },
        ),
        curse("radar", {
            onlyCategories: ["photo", "radius"],
            repeatReward: { draw: 2, keep: 1 },
        }),
        curse("horloge", {
            rewardMods: [{ unlimitedBonusKeep: true }],
        }),
        curse("extra-houden", {
            rewardMods: [
                { excludeCategories: ["photo"], extraKeep: 1 },
                { freeCategories: ["photo"] },
            ],
        }),
        curse("gokje", {
            rewardMods: [{ gamble: { threshold: 4, sides: 6 } }],
        }),
        curse("hand", { handBonus: 3, freeQuestions: 1 }),
        curse(
            "zandman",
            { deckOnly: ["time-bonus"] },
            { castingCost: { kind: "discard-hand", except: "time-bonus" } },
        ),
        curse(
            "zoek",
            { searchDeck: true },
            { castingCost: { kind: "discard-hand" } },
        ),
        curse(
            "station",
            { perStation: { draw: 1, keep: 1 }, requiresCompletion: true },
            { castingCost: { kind: "discard-random", count: 1 } },
        ),
        curse(
            "bonuskosten",
            { untilEndOfRound: true },
            { castingCost: { kind: "discard-bonus-minutes", minutes: 6 } },
        ),
        curse(
            "kleine-hand",
            { untilEndOfRound: true },
            { castingCost: { kind: "reduce-hand", by: 1 } },
        ),
        curse("kies", {
            rewardMods: [{ chooseCategory: true, extraDraw: 1 }],
        }),
    ],
}).cards;
const cat = { draw: 2, keep: 1, answerMinutes: 5 };
const rules = rulesSchema.parse({
    hidingMinutes: 30,
    handLimit: 6,
    categories: Object.fromEntries(
        [
            "matching",
            "measuring",
            "radius",
            "thermometer",
            "tentacles",
            "photo",
        ].map((c) => [c, cat]),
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
const radius = (key: number, r: number) => ({
    id: "radius",
    key,
    data: { lat: 51, lng: 5, radius: r, unit: "kilometers", within: true },
});

/** Zoeker Anna, verstopper Bram, vaste hand en deck; zoektijd is begonnen. */
const setup = (hand: string[], deck: string[]) => {
    let { game, player: host } = createGame("Host");
    const a = addPlayer(game, "Anna");
    const b = addPlayer(a.game, "Bram");
    game = b.game;
    const at = (m: number) => ({ content, now: T0 + m * MIN });
    const act = (who: string, action: object, m = 0) =>
        (game = applyAction(game, who, action, at(m)));
    act(host.id, { type: "create-team", name: "Rood" });
    act(b.player.id, { type: "create-team", name: "Blauw" });
    const [rood, blauw] = game.teams;
    act(a.player.id, { type: "join-team", teamId: rood.id });
    act(host.id, { type: "set-hider-team", teamId: blauw.id });
    act(host.id, { type: "set-map", map: {} });
    act(host.id, { type: "start" });
    game = { ...game, round: { ...game.round!, hand, deck } };
    return {
        act,
        anna: a.player.id,
        bram: b.player.id,
        get game(): Game {
            return game;
        },
        set(patch: Partial<NonNullable<Game["round"]>>) {
            game = { ...game, round: { ...game.round!, ...patch } };
        },
    };
};
const DECK = ["b3#1", "b4#1", "move#1", "b3#2", "b4#2", "move#2", "b3#3"];

test("vragenstop na elk nee, rest van de ronde", () => {
    const s = setup(["ban-nee#1"], DECK);
    s.act(s.bram, { type: "play-card", card: "ban-nee#1" }, 31);
    const q = (key: number, within: boolean) => ({
        ...radius(key, key),
        data: { ...radius(key, key).data, within },
    });
    s.act(
        s.anna,
        { type: "set-questions", questions: [q(1, true), q(2, false)] },
        31,
    );
    s.act(s.anna, { type: "ask-question", key: 1 }, 32);
    s.act(s.bram, { type: "answer-question", key: 1, answer: true }, 33);
    s.act(
        s.bram,
        { type: "keep-cards", cards: [s.game.round!.offer!.cards[0]] },
        33,
    );
    // Ja: geen stop.
    s.act(s.anna, { type: "ask-question", key: 2 }, 34);
    s.act(s.bram, { type: "answer-question", key: 2, answer: false }, 35);
    s.act(
        s.bram,
        { type: "keep-cards", cards: [s.game.round!.offer!.cards[0]] },
        35,
    );
    assert.equal(s.game.round!.banUntil, T0 + 55 * MIN);
    s.act(s.anna, { type: "set-questions", questions: [radius(3, 3)] }, 36);
    fails(
        () => s.act(s.anna, { type: "ask-question", key: 3 }, 40),
        /vragenstop/,
    );
    s.act(s.anna, { type: "ask-question", key: 3 }, 56);
});

test("voorwaardelijke curse: bij mislukken vragenstop en trekken en houden", () => {
    const s = setup(["gok#1", "b3#9"], DECK);
    s.act(
        s.bram,
        { type: "play-card", card: "gok#1", castingDiscard: ["b3#9"] },
        31,
    );
    const curseId = s.game.round!.curses[0].id;
    s.act(s.bram, { type: "curse-resolve", curseId, success: false }, 32);
    assert.equal(s.game.round!.banUntil, T0 + 62 * MIN);
    assert.equal(s.game.round!.offer!.cards.length, 2);
    assert.equal(s.game.round!.offer!.keep, 2);
    fails(
        () =>
            s.act(
                s.bram,
                { type: "curse-resolve", curseId, success: true },
                33,
            ),
        /niets af te handelen/,
    );
});

test("voorwaardelijke curse: gelukt = geen effect", () => {
    const s = setup(["gok#1", "b3#9"], DECK);
    s.act(
        s.bram,
        { type: "play-card", card: "gok#1", castingDiscard: ["b3#9"] },
        31,
    );
    s.act(
        s.bram,
        {
            type: "curse-resolve",
            curseId: s.game.round!.curses[0].id,
            success: true,
        },
        32,
    );
    assert.equal(s.game.round!.banUntil, null);
    assert.equal(s.game.round!.offer, null);
});

test("geheime vraag: verborgen tot de zoekers hem stellen, dan gaat de curse in", () => {
    const s = setup(["geheim#1"], DECK);
    s.set({
        asked: [
            {
                key: 9,
                category: "radius",
                subject: "radius:9kilometers",
                askedBy: s.anna,
                askedAt: 0,
                deadline: 0,
                answeredAt: 1,
                late: false,
            },
        ],
    });
    s.act(
        s.bram,
        { type: "play-card", card: "geheim#1", secret: "radius:2kilometers" },
        31,
    );
    const seeker = viewFor(s.game, s.anna, T0 + 31 * MIN).round!;
    assert.equal(seeker.curses.length, 0);
    const hider = viewFor(s.game, s.bram, T0 + 31 * MIN).round!;
    assert.equal(hider.curses[0].secret, "radius:2kilometers");
    s.act(s.anna, { type: "set-questions", questions: [radius(1, 2)] }, 32);
    s.act(s.anna, { type: "ask-question", key: 1 }, 33);
    const curse = s.game.round!.curses[0];
    assert.equal(curse.secretTriggeredAt, T0 + 33 * MIN);
    assert.equal(curse.endsAt, T0 + 48 * MIN);
    const after = viewFor(s.game, s.anna, T0 + 34 * MIN).round!;
    assert.equal(after.curses.length, 1);
    assert.equal(after.curses[0].secret, undefined);
});

test("geheime vraag: casting cost vraagt genoeg beantwoorde vragen", () => {
    const s = setup(["geheim#1"], DECK);
    fails(
        () =>
            s.act(
                s.bram,
                {
                    type: "play-card",
                    card: "geheim#1",
                    secret: "radius:2kilometers",
                },
                31,
            ),
        /vragen beantwoord/,
    );
});

test("alleen photo en radar tot een radar-hit; missers tellen niet", () => {
    const s = setup(["radar#1"], DECK);
    s.act(s.bram, { type: "play-card", card: "radar#1" }, 31);
    const miss = {
        ...radius(1, 1),
        data: { ...radius(1, 1).data, within: false },
    };
    s.act(
        s.anna,
        {
            type: "set-questions",
            questions: [
                miss,
                radius(2, 2),
                { id: "matching", key: 3, data: { type: "park" } },
            ],
        },
        31,
    );
    fails(
        () => s.act(s.anna, { type: "ask-question", key: 3 }, 32),
        /alleen een bepaalde/,
    );
    s.act(s.anna, { type: "ask-question", key: 1 }, 32);
    s.act(s.bram, { type: "answer-question", key: 1, answer: false }, 33);
    assert.equal(s.game.round!.asked[0].uncounted, true);
    s.act(
        s.bram,
        { type: "keep-cards", cards: [s.game.round!.offer!.cards[0]] },
        33,
    );
    // Dezelfde radar nog eens, nu een hit: curse eindigt.
    s.act(s.anna, { type: "ask-question", key: 2 }, 34);
    s.act(s.bram, { type: "answer-question", key: 2, answer: true }, 35);
    assert.notEqual(s.game.round!.curses[0].completedAt, null);
    s.act(
        s.bram,
        { type: "keep-cards", cards: [s.game.round!.offer!.cards[0]] },
        35,
    );
    s.act(s.anna, { type: "ask-question", key: 3 }, 36);
});

test("onbeperkt tijdbonussen houden telt als één kaart", () => {
    const s = setup(["horloge#1"], DECK);
    s.act(s.bram, { type: "play-card", card: "horloge#1" }, 31);
    s.act(s.anna, { type: "set-questions", questions: [radius(1, 1)] }, 32);
    s.act(s.anna, { type: "ask-question", key: 1 }, 32);
    s.act(s.bram, { type: "answer-question", key: 1, answer: true }, 33);
    assert.equal(s.game.round!.offer!.unlimitedBonus, true);
    // trek 2 (b3#1, b4#1): allebei houden mag.
    s.act(s.bram, { type: "keep-cards", cards: ["b3#1", "b4#1"] }, 33);
    assert.deepEqual(s.game.round!.hand.sort(), ["b3#1", "b4#1"]);
});

test("extra houden behalve foto, en foto-vragen zijn gratis", () => {
    const s = setup(["extra-houden#1"], DECK);
    s.act(s.bram, { type: "play-card", card: "extra-houden#1" }, 31);
    s.act(s.anna, { type: "set-questions", questions: [radius(1, 1)] }, 32);
    s.act(s.anna, { type: "ask-question", key: 1 }, 32);
    s.act(s.bram, { type: "answer-question", key: 1, answer: true }, 33);
    assert.equal(s.game.round!.offer!.keep, 2);
});

test("dobbelen na het antwoord: hoog = dubbel, laag = niets", () => {
    for (let n = 0; n < 12; n++) {
        const s = setup(["gokje#1"], DECK);
        s.act(s.bram, { type: "play-card", card: "gokje#1" }, 31);
        s.act(s.anna, { type: "set-questions", questions: [radius(1, 1)] }, 32);
        s.act(s.anna, { type: "ask-question", key: 1 }, 32);
        s.act(s.bram, { type: "answer-question", key: 1, answer: true }, 33);
        assert.equal(s.game.round!.offer!.gamble!.threshold, 4);
        s.act(s.bram, { type: "gamble-roll" }, 33);
        const offer = s.game.round!.offer;
        if (offer) {
            assert.equal(offer.cards.length, 4);
            assert.equal(offer.keep, 2);
            assert.ok(offer.gamble!.rolled! >= 4);
        } else {
            assert.equal(s.game.round!.discard.length >= 2, true);
        }
        fails(
            () => s.act(s.bram, { type: "gamble-roll" }, 33),
            /niets te dobbelen/,
        );
    }
});

test("hand +3 en een gratis volgende vraag", () => {
    const s = setup(["hand#1"], DECK);
    s.act(s.bram, { type: "play-card", card: "hand#1" }, 31);
    assert.equal(s.game.round!.handLimitBonus, 3);
    assert.equal(s.game.round!.freeQuestions, 1);
});

test("deck alleen tijdbonussen; cost: alles behalve tijdbonussen weg", () => {
    const s = setup(["zandman#1", "b3#9", "move#9"], DECK);
    s.act(s.bram, { type: "play-card", card: "zandman#1" }, 31);
    assert.deepEqual(s.game.round!.hand, ["b3#9"]);
    assert.ok(s.game.round!.deck.every((c) => c.startsWith("b")));
});

test("kaart uit het deck kiezen", () => {
    const s = setup(["zoek#1", "b3#9"], DECK);
    fails(
        () => s.act(s.bram, { type: "play-card", card: "zoek#1" }, 31),
        /uit het deck/,
    );
    const view = viewFor(s.game, s.bram, T0 + 31 * MIN).round!;
    assert.equal(view.searchableDeck!.length, DECK.length);
    s.act(s.bram, { type: "play-card", card: "zoek#1", target: "move#2" }, 31);
    assert.deepEqual(s.game.round!.hand, ["move#2"]);
    assert.ok(!s.game.round!.deck.includes("move#2"));
    // Zoekers zien het deck niet.
    assert.equal(
        viewFor(s.game, s.anna, T0 + 31 * MIN).round!.searchableDeck,
        null,
    );
});

test("trekken en houden per halte", () => {
    const s = setup(["station#1", "b3#9"], DECK);
    s.act(s.bram, { type: "play-card", card: "station#1" }, 31);
    assert.equal(s.game.round!.hand.length, 0);
    const curseId = s.game.round!.curses[0].id;
    s.act(s.bram, { type: "curse-station", curseId }, 32);
    assert.equal(s.game.round!.offer!.cards.length, 1);
    s.act(
        s.bram,
        { type: "keep-cards", cards: s.game.round!.offer!.cards },
        32,
    );
    assert.equal(s.game.round!.hand.length, 1);
});

test("casting cost: tijdbonussen met genoeg minuten weggooien", () => {
    const s = setup(["bonuskosten#1", "b3#9", "b4#9", "b3#8"], DECK);
    fails(
        () =>
            s.act(
                s.bram,
                {
                    type: "play-card",
                    card: "bonuskosten#1",
                    castingDiscard: ["b3#9"],
                },
                31,
            ),
        /minstens/,
    );
    s.act(
        s.bram,
        {
            type: "play-card",
            card: "bonuskosten#1",
            castingDiscard: ["b3#9", "b4#9"],
        },
        31,
    );
    assert.deepEqual(s.game.round!.hand, ["b3#8"]);
});

test("casting cost: handlimiet omlaag, hand moet nog passen", () => {
    const full = ["kleine-hand#1", "b3#1", "b3#2", "b3#3", "b4#1", "b4#2"];
    const s = setup(full, DECK);
    // 5 kaarten over na het spelen; de limiet is dan 5.
    s.act(s.bram, { type: "play-card", card: "kleine-hand#1" }, 31);
    assert.equal(s.game.round!.handLimitBonus, -1);
    const t = setup(
        [
            "kleine-hand#1",
            "b3#1",
            "b3#2",
            "b3#3",
            "b4#1",
            "b4#2",
            "move#1",
            "move#2",
        ],
        DECK,
    );
    assert.throws(
        () => t.act(t.bram, { type: "play-card", card: "kleine-hand#1" }, 31),
        GameError,
    );
});

test("casting cost: willekeurige kaart weggooien", () => {
    const s = setup(["station#1", "b3#9", "b4#9"], DECK);
    s.act(s.bram, { type: "play-card", card: "station#1" }, 31);
    assert.equal(s.game.round!.hand.length, 1);
});

test("curse met gekozen categorie: extra trekken bij alleen die categorie", () => {
    const s = setup(["kies#1"], DECK);
    fails(
        () => s.act(s.bram, { type: "play-card", card: "kies#1" }, 31),
        /vraagcategorie/,
    );
    s.act(
        s.bram,
        { type: "play-card", card: "kies#1", category: "radius" },
        31,
    );
    s.act(
        s.anna,
        {
            type: "set-questions",
            questions: [
                radius(1, 1),
                { id: "matching", key: 2, data: { type: "park" } },
            ],
        },
        32,
    );
    s.act(s.anna, { type: "ask-question", key: 1 }, 32);
    s.act(s.bram, { type: "answer-question", key: 1, answer: true }, 33);
    assert.equal(s.game.round!.offer!.cards.length, 3);
    assert.equal(s.game.round!.offer!.keep, 1);
});
