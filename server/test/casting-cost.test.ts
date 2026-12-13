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

const curseActiveAt = (
    g: ReturnType<typeof setup>,
    curseId: string,
    minutes: number,
) =>
    curseActive(
        g.game.round!.curses.find((c) => c.id === curseId)!,
        T0 + minutes * MIN,
    );

const play = (g: ReturnType<typeof setup>, card: string, extra = {}, at = 31) =>
    g.act(g.bram, { type: "play-card", card, ...extra }, at);

test("kaarten weggooien als casting cost: aantal, soort en eigenaar worden gecontroleerd", () => {
    const g = setup(["c-tijdbonus#1", "bonus#1", "veto#1", "c-aantal#1"]);
    // Zonder keuze, met de verkeerde soort of een kaart die je niet hebt
    fails(() => play(g, "c-tijdbonus#1"), /precies 1/);
    fails(
        () => play(g, "c-tijdbonus#1", { castingDiscard: ["veto#1"] }),
        /andere soort/,
    );
    fails(
        () => play(g, "c-tijdbonus#1", { castingDiscard: ["bonus#7"] }),
        /uit je hand/,
    );
    fails(
        () =>
            play(g, "c-tijdbonus#1", {
                castingDiscard: ["c-tijdbonus#1"],
            }),
        /uit je hand/,
    );
    play(g, "c-tijdbonus#1", { castingDiscard: ["bonus#1"] });
    assert.deepEqual(g.game.round!.hand, ["veto#1", "c-aantal#1"]);
    const curse1 = g.game.round!.curses[0];
    assert.equal(curse1.cost?.kind, "discard");
    assert.ok(curseActiveAt(g, curse1.id, 32));
    // De zoekers zien niet eens hoeveel kaarten er weggingen (handgrootte is geheim)
    const log = viewFor(g.game, g.anna).round!.log.at(-1)!;
    assert.equal(log.count, null);
    assert.equal(log.cards, null);

    // Aantal hangt van de spelgrootte af (klein = 1, medium = 2)
    const game = { ...g.game, size: "medium" as const };
    assert.equal(
        (
            viewFor(game, g.bram).round!.hand!.find((c) => c.id === "c-aantal")!
                .castingCost as { count: number }
        ).count,
        2,
    );
});

test("hele hand weggooien", () => {
    const g = setup(["c-hand#1", "veto#1", "bonus#1"]);
    play(g, "c-hand#1");
    assert.deepEqual(g.game.round!.hand, []);
    assert.equal(g.game.round!.curses[0].cost?.discarded, 2);
    assert.equal(g.game.round!.discard.length, 3);
});

test("voorwaarde voor de zoekers moet bevestigd worden", () => {
    const g = setup(["c-afstand#1"]);
    fails(() => play(g, "c-afstand#1"), /Bevestig/);
    play(g, "c-afstand#1", { confirmed: true });
    assert.equal(g.game.round!.curses[0].cost?.minDistanceKm, 2);
});

test("voorwaarde in eigen woorden met een maximale afstand per spelgrootte", () => {
    const g = setup(["c-binnen#1"]);
    fails(() => play(g, "c-binnen#1"), /Bevestig/);
    play(g, "c-binnen#1", { confirmed: true });
    const cost = g.game.round!.curses[0].cost!;
    assert.equal(cost.text, "Binnen {distance} van iets verzonnens");
    assert.equal(cost.maxDistanceKm, 0.3);
    assert.equal(cost.minDistanceKm, undefined);
    assert.equal(cost.pending, false);
});

test("voorwaarde met alleen tekst", () => {
    const g = setup(["c-tekst#1"]);
    play(g, "c-tekst#1", { confirmed: true });
    assert.equal(g.game.round!.curses[0].cost?.text, "Allemaal op één been");
});

test("lege voorwaardetekst wordt geweigerd", () => {
    assert.throws(() =>
        cardsFileSchema.parse({
            cards: [
                curse("c-leeg", { kind: "seekers-condition", text: "   " }),
            ],
        }),
    );
});

test("opdracht met bewijs: de curse gaat pas in na het bewijs", () => {
    const g = setup(["c-opdracht#1"]);
    g.act(g.anna, { type: "set-questions", questions: [radius(1)] }, 1);
    play(g, "c-opdracht#1");
    const curseId = g.game.round!.curses[0].id;
    assert.equal(g.game.round!.curses[0].cost?.pending, true);
    // Nog niet actief: zoekers mogen vragen stellen
    assert.ok(!curseActiveAt(g, curseId, 32));
    // Zonder bewijs kan het niet; met een video terwijl een foto gevraagd wordt ook niet
    fails(() => g.act(g.bram, { type: "curse-pay", curseId }, 33), /bewijs/);
    fails(
        () =>
            payCurse(
                g.game,
                g.bram,
                curseId,
                { file: { id: "x", type: "video/mp4" } },
                T0 + 33 * MIN,
            ),
        /foto/,
    );
    fails(
        () =>
            payCurse(
                g.game,
                g.anna,
                curseId,
                { file: { id: "x", type: "image/jpeg" } },
                T0 + 33 * MIN,
            ),
        /verstopteam/,
    );
    const paid = payCurse(
        g.game,
        g.bram,
        curseId,
        { file: { id: "x", type: "image/jpeg" } },
        T0 + 40 * MIN,
    );
    const done = paid.round!.curses[0];
    assert.equal(done.cost?.pending, false);
    assert.equal(done.endsAt, T0 + 50 * MIN);
    assert.ok(curseActive(done, T0 + 41 * MIN));
    fails(
        () => payCurse(paid, g.bram, curseId, {}, T0 + 41 * MIN),
        /niets meer/,
    );
});

test("opdracht zonder bewijs: de verstoppers melden dat ze klaar zijn", () => {
    const g = setup(["c-klus#1"]);
    play(g, "c-klus#1");
    const curseId = g.game.round!.curses[0].id;
    g.act(g.bram, { type: "curse-pay", curseId }, 32);
    assert.ok(curseActiveAt(g, curseId, 33));
    fails(
        () =>
            payCurse(
                g.game,
                g.bram,
                curseId,
                { file: { id: "x", type: "image/jpeg" } },
                T0 + 34 * MIN,
            ),
        /niets meer/,
    );
});

test("dobbelsteen: uitkomst moet kloppen; even = geen effect", () => {
    const g = setup(["c-dobbel#1", "c-dobbel#2"]);
    play(g, "c-dobbel#1");
    const curseId = g.game.round!.curses[0].id;
    const video = { id: "v", type: "video/mp4" };
    const pay = (roll: number | undefined, type = video.type) =>
        payCurse(
            g.game,
            g.bram,
            curseId,
            { file: { id: "v", type }, roll },
            T0 + 40 * MIN,
        );
    fails(() => pay(undefined), /gegooid/);
    fails(() => pay(7), /gegooid/);
    fails(() => pay(4, "image/jpeg"), /video/);
    const even = pay(4).round!.curses[0];
    assert.equal(even.cost?.roll, 4);
    assert.notEqual(even.completedAt, null);
    assert.ok(!curseActive(even, T0 + 41 * MIN));
    const odd = pay(3).round!.curses[0];
    assert.equal(odd.completedAt, null);
    assert.ok(curseActive(odd, T0 + 41 * MIN));
});

test("tekst met {variabelen} krijgt de waarde voor de spelgrootte", () => {
    const g = setup(["c-opdracht#1"]);
    const text = (size: "small" | "large" | null) =>
        viewFor({ ...g.game, size }, g.bram).round!.hand![0].text;
    assert.equal(text("small"), "Tekst met 1 km.");
    assert.equal(text("large"), "Tekst met 3 km.");
    assert.equal(text(null), "Tekst met 2 km.");
});

test("casting cost hoort alleen bij curses", () => {
    assert.throws(() =>
        cardsFileSchema.parse({
            cards: [
                {
                    id: "x",
                    type: "powerup",
                    title: "X",
                    effect: { kind: "veto" },
                    castingCost: { kind: "discard-hand" },
                },
            ],
        }),
    );
});

test("meerdere curses tegelijk: de zoekers zien ze allemaal", () => {
    const g = setup(["c-klus#1", "c-afstand#1", "c-opdracht#1"]);
    play(g, "c-klus#1", {}, 31);
    play(g, "c-afstand#1", { confirmed: true }, 32);
    play(g, "c-opdracht#1", {}, 33);
    // Zoekers zien een curse pas als de casting cost betaald is
    assert.equal(viewFor(g.game, g.anna).round!.curses.length, 1);
    const [klus, , opdracht] = g.game.round!.curses;
    g.act(g.bram, { type: "curse-pay", curseId: klus.id }, 34);
    const paid = payCurse(
        g.game,
        g.bram,
        opdracht.id,
        { file: { id: "x", type: "image/jpeg" } },
        T0 + 35 * MIN,
    );
    const view = viewFor(paid, g.anna).round!;
    assert.equal(view.curses.length, 3);
    assert.equal(view.curses.filter((c) => c.cost?.pending).length, 0);
});

test("curse zonder blijvend effect krijgt een betaaltijd bij dobbelsteen", () => {
    const g = setup(["c-dobbel#1"]);
    play(g, "c-dobbel#1");
    const curseId = g.game.round!.curses[0].id;
    const paid = payCurse(
        g.game,
        g.bram,
        curseId,
        { file: { id: "v", type: "video/mp4" }, roll: 2 },
        T0 + 40 * MIN,
    );
    assert.equal(paid.round!.curses[0].cost?.paidAt, T0 + 40 * MIN);
});
