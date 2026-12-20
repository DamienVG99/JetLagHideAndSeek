import assert from "node:assert/strict";
import { test } from "node:test";

import {
    type Content,
    applyExpert,
    cardsFileSchema,
    rulesSchema,
} from "../src/content.ts";
import { answerPhoto } from "../src/actions/questions.ts";
import { updateEndgame, type Fix } from "../src/endgame.ts";
import {
    addPlayer,
    applyAction,
    createGame,
    type Game,
    GameError,
} from "../src/game.ts";

// Verzonnen kaarten en getallen: geen officiële inhoud.
const card = (id: string, type: string, effect: object, extra = {}) => ({
    id,
    type,
    title: id,
    effect,
    ...extra,
});
const cards = cardsFileSchema.parse({
    expansions: [
        {
            id: "pro",
            name: "Pro",
            expert: true,
            removeBase: [{ type: "curse" }, { type: "time-bonus", minutes: 5 }],
        },
    ],
    cards: [
        card("veto", "powerup", { kind: "veto" }),
        card("move", "powerup", { kind: "move" }, { count: 6 }),
        card("rand", "powerup", { kind: "randomize" }),
        card("b5", "time-bonus", { kind: "time-bonus", minutes: 5 }),
        card("b9", "time-bonus", { kind: "time-bonus", minutes: 9 }),
        card("c-gewoon", "curse", { kind: "curse", untilEndOfRound: true }),
        card(
            "c-pro",
            "curse",
            { kind: "curse", untilEndOfRound: true },
            { expansion: "pro" },
        ),
        card(
            "b-rand",
            "time-bonus",
            {
                kind: "time-bonus-random",
                minutesPerPip: { small: 2, medium: 3, large: 4 },
                dice: 2,
            },
            { expansion: "pro" },
        ),
        card(
            "b-pro",
            "time-bonus",
            { kind: "time-bonus", minutes: 3 },
            { expansion: "pro", count: 4 },
        ),
    ],
});
const cat = { draw: 2, keep: 1, answerMinutes: 5 };
const rules = rulesSchema.parse({
    hidingMinutes: 30,
    hidingZone: { radius: 500, unit: "meters" },
    handLimit: 5,
    categories: {
        matching: cat,
        measuring: cat,
        radius: cat,
        thermometer: cat,
        tentacles: cat,
        photo: cat,
    },
    questionMenu: {
        radius: [
            { radius: 1, unit: "kilometers" },
            { radius: 2, unit: "kilometers" },
        ],
        measuring: [{ type: "park" }],
    },
    expert: {
        handLimit: 6,
        removeCategories: ["measuring", "tentacles"],
        categories: {
            radius: { noDraw: 4, noKeep: 2 },
            weather: { draw: 2, keep: 1, answerMinutes: 5 },
        },
        startingEffects: ["veto"],
        endgame: { cannotAnswer: true, leaveAfterMinutes: 20 },
    },
});
const content: Content = {
    ok: true,
    cards: cards.cards,
    expansions: cards.expansions,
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
const radius = (key: number, r: number, within = true) => ({
    id: "radius",
    key,
    data: { lat: 51, lng: 5, radius: r, unit: "kilometers", within },
});

const start = (expertOn: boolean) => {
    let { game, player: host } = createGame("Host");
    const a = addPlayer(game, "Anna");
    const b = addPlayer(a.game, "Bram");
    game = b.game;
    const act = (who: string, action: object, minutes = 0) =>
        (game = applyAction(game, who, action, {
            content,
            now: T0 + minutes * MIN,
        }));
    act(host.id, { type: "create-team", name: "Rood" });
    act(b.player.id, { type: "create-team", name: "Blauw" });
    const [rood, blauw] = game.teams;
    act(a.player.id, { type: "join-team", teamId: rood.id });
    act(host.id, { type: "set-hider-team", teamId: blauw.id });
    act(host.id, { type: "set-map", map: {} });
    act(host.id, {
        type: "set-expansion",
        expansion: "pro",
        enabled: expertOn,
    });
    act(host.id, { type: "start" });
    return {
        act,
        anna: a.player.id,
        bram: b.player.id,
        get game(): Game {
            return game;
        },
    };
};

test("applyExpert voegt categorieën samen en haalt er weg", () => {
    const r = applyExpert(rules);
    assert.equal(r.handLimit, 6);
    assert.deepEqual(Object.keys(r.categories).sort(), [
        "matching",
        "photo",
        "radius",
        "thermometer",
        "weather",
    ]);
    assert.equal(r.categories.radius!.noDraw, 4);
    assert.equal(r.categories.radius!.draw, 2);
});

test("een nieuwe categorie in expert moet volledig zijn", () => {
    const bad = rulesSchema.safeParse({
        ...rules,
        expert: { categories: { weather: { draw: 2 } } },
    });
    assert.equal(bad.success, false);
});

test("expert aan: basis-curses en 5-minutenbonussen weg, expert-kaarten erin, veto in de hand", () => {
    const s = start(true);
    const round = s.game.round!;
    const all = [...round.deck, ...round.hand].map((c) => c.split("#")[0]);
    assert.ok(!all.includes("c-gewoon"));
    assert.ok(!all.includes("b5"));
    assert.ok(all.includes("b9"));
    assert.ok(all.includes("c-pro"));
    assert.equal(all.filter((c) => c === "b-pro").length, 4);
    assert.deepEqual(
        round.hand.map((c) => c.split("#")[0]),
        ["veto"],
    );
    assert.equal(s.game.content!.expert, true);
    assert.equal(s.game.content!.rules.handLimit, 6);
});

test("expert uit: het basisdeck blijft zoals het was", () => {
    const s = start(false);
    const round = s.game.round!;
    const all = [...round.deck, ...round.hand].map((c) => c.split("#")[0]);
    assert.ok(all.includes("c-gewoon"));
    assert.ok(all.includes("b5"));
    assert.ok(!all.includes("c-pro"));
    assert.deepEqual(round.hand, []);
    assert.equal(s.game.content!.expert, undefined);
});

test("expert: measuring is weg, een nee op radar levert meer op", () => {
    const s = start(true);
    s.act(
        s.anna,
        {
            type: "set-questions",
            questions: [
                radius(1, 1),
                { id: "measuring", key: 2, data: { type: "park" } },
            ],
        },
        31,
    );
    fails(
        () => s.act(s.anna, { type: "ask-question", key: 2 }, 32),
        /Geen regels/,
    );
    s.act(s.anna, { type: "ask-question", key: 1 }, 32);
    s.act(s.bram, { type: "answer-question", key: 1, answer: false }, 33);
    const offer = s.game.round!.offer!;
    assert.equal(offer.cards.length, 4);
    assert.equal(offer.keep, 2);
});

test("expert: een ja levert het gewone aantal op", () => {
    const s = start(true);
    s.act(s.anna, { type: "set-questions", questions: [radius(1, 1)] }, 31);
    s.act(s.anna, { type: "ask-question", key: 1 }, 32);
    s.act(s.bram, { type: "answer-question", key: 1, answer: true }, 33);
    assert.equal(s.game.round!.offer!.cards.length, 2);
    assert.equal(s.game.round!.offer!.keep, 1);
});

test("expert: dezelfde vraag mag niet opnieuw, tot alle vragen gesteld zijn", () => {
    const s = start(true);
    const answer = (key: number, minutes: number) => {
        s.act(s.anna, { type: "ask-question", key }, minutes);
        s.act(
            s.bram,
            { type: "answer-question", key, answer: true },
            minutes + 1,
        );
        const offer = s.game.round!.offer!;
        const keep = offer.cards.slice(0, offer.keep);
        s.act(s.bram, { type: "keep-cards", cards: keep }, minutes + 1);
    };
    s.act(
        s.anna,
        {
            type: "set-questions",
            questions: [radius(1, 1), radius(2, 1), radius(3, 2), radius(4, 1)],
        },
        31,
    );
    answer(1, 32);
    fails(
        () => s.act(s.anna, { type: "ask-question", key: 2 }, 35),
        /niet opnieuw/,
    );
    answer(3, 36);
    // Alle twee de radius-vragen uit het menu zijn gesteld: opnieuw beginnen.
    answer(4, 40);
});

test("expert: weer-vraag, antwoord hoger of lager en beloning", () => {
    const s = start(true);
    s.act(s.anna, { type: "ask-weather", metric: "wind" }, 31);
    assert.equal(s.game.round!.asked[0].category, "weather");
    fails(
        () => s.act(s.anna, { type: "ask-weather", metric: "humidity" }, 32),
        /nog een vraag open/,
    );
    s.act(s.bram, { type: "answer-weather", key: -1, answer: "higher" }, 33);
    assert.equal(s.game.round!.asked[0].weather, "higher");
    assert.equal(s.game.round!.offer!.cards.length, 2);
    s.act(
        s.bram,
        { type: "keep-cards", cards: [s.game.round!.offer!.cards[0]] },
        34,
    );
    fails(
        () => s.act(s.anna, { type: "ask-weather", metric: "wind" }, 40),
        /niet opnieuw/,
    );
});

test("zonder expert zijn weer-vragen niet mogelijk", () => {
    const s = start(false);
    fails(
        () => s.act(s.anna, { type: "ask-weather", metric: "wind" }, 31),
        /Weer-vragen staan niet/,
    );
});

test("willekeurige tijdbonus: de server gooit bij het einde en bewaart de worpen", () => {
    const s = start(true);
    s.act(s.anna, { type: "claim-found" }, 31);
    const game = s.act(s.bram, { type: "confirm-found" }, 32) as Game;
    assert.equal(game.round!.endedAt !== null, true);
    // Zonder de kaart in de hand geen worpen.
    assert.equal(game.results[0].bonusRolls, undefined);

    const t = start(true);
    t.act(t.bram, { type: "end-hiding" }, 1);
    const withCard = {
        ...t.game,
        round: { ...t.game.round!, hand: ["b-rand#1", "b9#1"] },
    };
    const done = applyAction(
        applyAction(
            withCard,
            t.anna,
            { type: "claim-found" },
            {
                content,
                now: T0 + 5 * MIN,
            },
        ),
        t.bram,
        { type: "confirm-found" },
        { content, now: T0 + 6 * MIN },
    );
    const result = done.results[0];
    assert.equal(result.bonusRolls!.length, 1);
    const [roll] = result.bonusRolls!;
    assert.ok(roll.roll >= 2 && roll.roll <= 12);
    // Medium: 3 minuten per oog; plus de vaste bonus van 9 minuten.
    assert.equal(roll.minutes, roll.roll * 3);
    assert.equal(result.bonusMinutes, 9 + roll.minutes);
});

test("een willekeurige tijdbonus speel je niet", () => {
    const s = start(true);
    const withCard = {
        ...s.game,
        round: { ...s.game.round!, hand: ["b-rand#1"] },
    };
    fails(
        () =>
            applyAction(
                withCard,
                s.bram,
                { type: "play-card", card: "b-rand#1" },
                { content, now: T0 + 31 * MIN },
            ),
        /tijdbonus speel je niet/,
    );
});

/** Endgame: een zoeker binnen of buiten het verstopgebied rond de halte. */
const endgameGame = () => {
    const s = start(true);
    s.act(s.bram, { type: "end-hiding" }, 1);
    const game: Game = {
        ...s.game,
        round: {
            ...s.game.round!,
            hiderStop: { lat: 51, lng: 5, name: "Halte" },
        },
    };
    return { s, game };
};
const at = (lat: number, minutes: number): Map<string, Fix> =>
    new Map([["x", { lat, lng: 5, at: T0 + minutes * MIN }]]);

test("expert-endgame stopt pas als de zoekers 20 minuten buiten zijn", () => {
    const { s, game } = endgameGame();
    const withSeeker = (g: Game, lat: number, minutes: number) =>
        updateEndgame(
            {
                ...g,
                players: g.players.map((p) =>
                    p.id === s.anna ? { ...p, id: "x" } : p,
                ),
            },
            at(lat, minutes),
            T0 + minutes * MIN,
        );
    // Binnen het gebied: de endgame begint.
    let g = withSeeker(game, 51.0001, 5)!;
    assert.notEqual(g.round!.endgameAt, null);
    // Buiten: de endgame loopt door, de klok voor "buiten" start.
    g = withSeeker(g, 51.1, 6)!;
    assert.notEqual(g.round!.endgameAt, null);
    assert.equal(g.round!.endgameOutsideAt, T0 + 6 * MIN);
    // Na 19 minuten nog niet voorbij.
    assert.equal(withSeeker(g, 51.1, 25), null);
    // Na 20 minuten buiten is de endgame voorbij.
    g = withSeeker(g, 51.1, 26)!;
    assert.equal(g.round!.endgameAt, null);
    assert.equal(g.round!.endgameOutsideAt, null);
});

test("expert-endgame: kan niet beantwoorden telt als antwoord en geeft kaarten", () => {
    const { s, game } = endgameGame();
    const g = { ...game, round: { ...game.round!, endgameAt: T0 + 5 * MIN } };
    const asked = applyAction(
        applyAction(
            g,
            s.anna,
            { type: "set-questions", questions: [radius(1, 1)] },
            { content, now: T0 + 6 * MIN },
        ),
        s.anna,
        { type: "ask-question", key: 1 },
        { content, now: T0 + 7 * MIN },
    );
    const done = applyAction(
        asked,
        s.bram,
        { type: "cannot-answer", key: 1 },
        { content, now: T0 + 8 * MIN },
    );
    assert.equal(done.round!.asked[0].cannotAnswer, true);
    assert.equal(done.round!.offer!.cards.length, 2);
    // Buiten de endgame mag het niet.
    fails(
        () =>
            applyAction(
                asked.round!.endgameAt === null
                    ? asked
                    : { ...asked, round: { ...asked.round!, endgameAt: null } },
                s.bram,
                { type: "cannot-answer", key: 1 },
                { content, now: T0 + 8 * MIN },
            ),
        /alleen in de endgame/,
    );
});

test("weer-vraag met waarden: de server bepaalt hoger of lager", () => {
    const s = start(true);
    s.act(
        s.anna,
        {
            type: "ask-weather",
            metric: "temperature",
            values: { temperature: 12.5 },
        },
        31,
    );
    assert.equal(s.game.round!.asked[0].seekerValues!.temperature, 12.5);
    // Het gekozen antwoord telt niet als de waarden verschillen.
    s.act(
        s.bram,
        {
            type: "answer-weather",
            key: -1,
            answer: "lower",
            values: { temperature: 15 },
        },
        33,
    );
    assert.equal(s.game.round!.asked[0].weather, "higher");
    assert.equal(s.game.round!.asked[0].hiderValues!.temperature, 15);
});

test("weer-vraag met gelijke waarden: de verstopper kiest", () => {
    const s = start(true);
    s.act(
        s.anna,
        { type: "ask-weather", metric: "wind", values: { wind: 10 } },
        31,
    );
    fails(
        () =>
            s.act(
                s.bram,
                { type: "answer-weather", key: -1, values: { wind: 10 } },
                33,
            ),
        /hoger of lager/,
    );
    s.act(
        s.bram,
        {
            type: "answer-weather",
            key: -1,
            answer: "lower",
            values: { wind: 10 },
        },
        34,
    );
    assert.equal(s.game.round!.asked[0].weather, "lower");
});

test("random-kaart op een weer-vraag kiest een andere soort", () => {
    const s = start(true);
    s.act(s.anna, { type: "ask-weather", metric: "wind" }, 31);
    const withCard = {
        ...s.game,
        round: { ...s.game.round!, hand: ["rand#1"] },
    };
    const done = applyAction(
        withCard,
        s.bram,
        { type: "play-card", card: "rand#1" },
        { content, now: T0 + 32 * MIN },
    );
    const q = done.round!.asked[0];
    assert.equal(q.randomized, true);
    assert.notEqual(q.metric, "wind");
    assert.equal(q.subject, `weather:${q.metric}`);
    assert.equal(q.deadline, T0 + 37 * MIN);
});

test("foto-vraag met meerdere bestanden of video: pas af na het laatste", () => {
    const s = start(true);
    const rl = s.game.content!.rules;
    rl.questionMenu!.photo = [
        {
            id: "drie",
            text: "Verzonnen",
            proof: "photo-or-video",
            count: 2,
        } as any,
        { id: "film", text: "Verzonnen film", proof: "video", count: 1 } as any,
    ];
    s.act(s.anna, { type: "ask-photo", question: "drie" }, 31);
    const key = s.game.round!.pendingKey!;
    const part = (id: string, type: string) =>
        answerPhoto(s.game, s.bram, key, { id, type }, T0 + 32 * MIN);
    const half = part("a", "image/jpeg");
    // Eerste deel: vraag nog open, niets getrokken
    assert.equal(half.round!.pendingKey, key);
    assert.equal(half.round!.offer, null);
    assert.equal(half.round!.asked[0].photoParts!.length, 1);
    const g = (s.act as any) && half; // alleen lezen
    const done = answerPhoto(
        g,
        s.bram,
        key,
        { id: "b", type: "video/mp4" },
        T0 + 33 * MIN,
    );
    assert.equal(done.round!.pendingKey, null);
    assert.equal(done.round!.asked[0].photos!.length, 2);
    assert.equal(done.round!.asked[0].photo!.id, "a");
    assert.equal(done.round!.asked[0].photoParts, undefined);
});

test("foto-vraag die een video vraagt weigert een foto", () => {
    const s = start(true);
    s.game.content!.rules.questionMenu!.photo = [
        { id: "film", text: "Verzonnen film", proof: "video" } as any,
    ];
    s.act(s.anna, { type: "ask-photo", question: "film" }, 31);
    const key = s.game.round!.pendingKey!;
    fails(
        () =>
            answerPhoto(
                s.game,
                s.bram,
                key,
                { id: "a", type: "image/png" },
                T0 + 32 * MIN,
            ),
        /video/,
    );
});

test("weer-vraag bewaart de momentopname voor de kaart", () => {
    const s = start(true);
    const grid = [
        [52, 5, 10],
        [52, 6, 12],
        [53, 5, 11],
        [53, 6, 14],
    ];
    s.act(
        s.anna,
        {
            type: "ask-weather",
            metric: "temperature",
            values: { temperature: 12 },
            grid,
        },
        31,
    );
    assert.deepEqual(s.game.round!.asked[0].weatherGrid, grid);
    // Te weinig punten: geweigerd door het schema
    assert.throws(() =>
        s.act(
            s.anna,
            { type: "ask-weather", metric: "wind", grid: [[1, 2, 3]] },
            40,
        ),
    );
});

test("weer-antwoord kan de zone weglaten als die de verstopper uitsluit", () => {
    const s = start(true);
    const grid = [
        [52, 5, 10],
        [52, 6, 12],
        [53, 5, 11],
        [53, 6, 14],
    ];
    const ask = () =>
        s.act(
            s.anna,
            {
                type: "ask-weather",
                metric: "temperature",
                values: { temperature: 12 },
                grid,
                at: [52.5, 5.5],
            },
            31,
        );
    ask();
    assert.deepEqual(s.game.round!.asked[0].weatherAt, [52.5, 5.5]);
    const key = s.game.round!.pendingKey!;
    s.act(
        s.bram,
        {
            type: "answer-weather",
            key,
            values: { temperature: 13 },
            zoneOk: false,
        },
        32,
    );
    assert.equal(s.game.round!.asked[0].weather, "higher");
    assert.equal(s.game.round!.asked[0].weatherGrid, undefined);
});

test("weer-vraag uit de kaart-app: stellen als andere vragen, antwoord komt in de vraag", () => {
    const s = start(true);
    const q = {
        id: "weather",
        key: 0.42,
        data: {
            lat: 52.5,
            lng: 5.5,
            metric: "temperature",
            value: 12,
            grid: [
                [52, 5, 10],
                [52, 6, 12],
                [53, 5, 11],
                [53, 6, 14],
            ],
            higher: true,
            drag: true,
            hidden: false,
        },
    };
    s.act(s.anna, { type: "set-questions", questions: [q] }, 31);
    s.act(s.anna, { type: "ask-question", key: 0.42 }, 32);
    const asked = s.game.round!.asked[0];
    assert.equal(asked.category, "weather");
    assert.equal(asked.subject, "weather:temperature");
    assert.deepEqual(asked.seekerValues, { temperature: 12 });
    assert.equal((s.game.questions as any[])[0].data.drag, false);
    // Zelfde vraag niet nog eens (Expert: vragen niet opnieuw)
    s.act(
        s.bram,
        {
            type: "answer-weather",
            key: 0.42,
            values: { temperature: 9 },
            zoneOk: true,
        },
        33,
    );
    const stored = (s.game.questions as any[])[0].data;
    assert.equal(stored.higher, false);
    assert.equal(stored.hidden, false);
    assert.equal(stored.drag, false);
    assert.equal(s.game.round!.asked[0].weather, "lower");
});
