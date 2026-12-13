import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";

import { loadContent } from "../src/content.ts";
import {
    addPlayer,
    applyAction,
    createGame,
    type Game,
    GameError,
    viewFor,
} from "../src/game.ts";

// Voorbeeldregels: 30 min verstoppen, hand 5, per vraag trek 2 houd 1, 5 min antwoordtijd.
const content = await loadContent(join(import.meta.dirname, "../examples"));
assert.ok(content.ok);
const MIN = 60_000;
const T0 = 1_000_000;

const fails = (fn: () => unknown, message: RegExp) =>
    assert.throws(
        fn,
        (e: unknown) => e instanceof GameError && message.test(e.message),
    );

/** Rood (host + Anna) zoekt, Blauw (Bram) verstopt zich. */
const started = (locked = true) => {
    let { game, player: host } = createGame("Host");
    const a = addPlayer(game, "Anna");
    const b = addPlayer(a.game, "Bram");
    game = b.game;
    const act = (who: string, action: object) =>
        (game = applyAction(game, who, action, { content, now: T0 }));
    act(host.id, { type: "create-team", name: "Rood" });
    act(b.player.id, { type: "create-team", name: "Blauw" });
    const [rood, blauw] = game.teams;
    act(a.player.id, { type: "join-team", teamId: rood.id });
    act(host.id, { type: "set-hider-team", teamId: blauw.id });
    act(host.id, { type: "set-map", map: { location: 1 } });
    act(host.id, { type: "set-size", size: "large" });
    act(host.id, { type: "start" });
    // De meeste tests beginnen na het vastzetten van het verstopteam.
    if (locked) {
        game = { ...game, round: { ...game.round!, awaitingLock: false } };
    }
    return { game, host, anna: a.player, bram: b.player, rood, blauw };
};

const radius = (key: number, radius = 1) => ({
    id: "radius",
    key,
    data: { lat: 51, lng: 5, radius, unit: "kilometers", within: true },
});

const run = (initial: Game) => {
    let game = initial;
    return {
        get game() {
            return game;
        },
        act(who: string, action: object, minutes: number) {
            game = applyAction(game, who, action, {
                content,
                now: T0 + minutes * MIN,
            });
            return game;
        },
    };
};

test("zoektijd begint pas bij het vastzetten op een halte", () => {
    const s = started(false);
    const g = run(s.game);
    assert.equal(g.game.round!.awaitingLock, true);
    // Verstoptijd is om, maar nog niet vastgezet: zoeken kan niet.
    fails(
        () => g.act(s.anna.id, { type: "ask-question", key: 1 }, 31),
        /verstoptijd/,
    );
    fails(() => g.act(s.anna.id, { type: "claim-found" }, 31), /verstoptijd/);
    const stop = { lat: 51.1, lng: 5.2 };
    g.act(
        s.bram.id,
        { type: "set-hider-stop", from: stop, ...stop, name: "Halte" },
        34,
    );
    const round = g.game.round!;
    assert.equal(round.awaitingLock, false);
    assert.equal(round.hidingEndsAt, T0 + 34 * MIN);
    // De zoektijd telt vanaf het vastzetten.
    g.act(s.anna.id, { type: "claim-found" }, 40);
    g.act(s.bram.id, { type: "confirm-found", location: stop }, 41);
    assert.equal(g.game.results[0].seekingMs, 6 * MIN);
});

test("noodrem: alleen de spelleider start het zoeken zonder vastzetten", () => {
    const s = started(false);
    const g = run(s.game);
    fails(() => g.act(s.host.id, { type: "start-seeking" }, 10), /al begonnen/);
    fails(() => g.act(s.bram.id, { type: "start-seeking" }, 31), /spelleider/);
    g.act(s.host.id, { type: "start-seeking" }, 33);
    assert.equal(g.game.round!.awaitingLock, false);
    assert.equal(g.game.round!.hidingEndsAt, T0 + 33 * MIN);
    fails(() => g.act(s.host.id, { type: "start-seeking" }, 34), /al begonnen/);
});

test("ronde 1 start met verstoptijd en een geschud deck", () => {
    const { game, blauw } = started();
    const round = game.round!;
    assert.equal(round.hiderTeamId, blauw.id);
    assert.equal(round.hidingEndsAt, T0 + 30 * MIN);
    assert.equal(round.deck.length, 13);
    assert.deepEqual(round.hand, []);
});

test("vragen pas na de verstoptijd, één tegelijk, alleen door zoekers", () => {
    const s = started();
    const g = run(s.game);
    g.act(s.anna.id, { type: "set-questions", questions: [radius(1)] }, 1);
    fails(
        () => g.act(s.anna.id, { type: "ask-question", key: 1 }, 10),
        /verstoptijd/,
    );
    fails(
        () =>
            g.act(
                s.bram.id,
                { type: "set-questions", questions: [radius(1)] },
                31,
            ),
        /Verstoppers/,
    );
    fails(
        () => g.act(s.bram.id, { type: "ask-question", key: 1 }, 31),
        /zoekers/,
    );
    g.act(s.anna.id, { type: "ask-question", key: 1 }, 31);
    const asked = g.game.round!.asked[0];
    assert.equal(asked.deadline, T0 + 36 * MIN);
    assert.equal(g.game.round!.pendingKey, 1);

    g.act(
        s.anna.id,
        { type: "set-questions", questions: [radius(1), radius(2, 5)] },
        32,
    );
    fails(
        () => g.act(s.host.id, { type: "ask-question", key: 2 }, 32),
        /nog een vraag open/,
    );
});

test("gestelde vragen liggen vast en kunnen niet weg", () => {
    const s = started();
    const g = run(s.game);
    g.act(s.anna.id, { type: "set-questions", questions: [radius(1)] }, 1);
    g.act(s.anna.id, { type: "ask-question", key: 1 }, 31);
    // Straal aanpassen en de vraag verwijderen: beide genegeerd.
    const changed = radius(1, 99);
    (changed.data as any).collapsed = true;
    g.act(s.anna.id, { type: "set-questions", questions: [changed] }, 32);
    const q = g.game.questions[0] as any;
    assert.equal(q.data.radius, 1);
    assert.equal(q.data.collapsed, true);
    g.act(s.anna.id, { type: "set-questions", questions: [] }, 33);
    assert.equal(g.game.questions.length, 1);
});

test("antwoord: komt op de kaart, te laat wordt gemarkeerd, kaarten getrokken", () => {
    const s = started();
    const g = run(s.game);
    g.act(s.anna.id, { type: "set-questions", questions: [radius(1)] }, 1);
    g.act(s.anna.id, { type: "ask-question", key: 1 }, 31);
    fails(
        () =>
            g.act(
                s.anna.id,
                { type: "answer-question", key: 1, answer: false },
                32,
            ),
        /verstopteam/,
    );
    fails(
        () =>
            g.act(
                s.bram.id,
                { type: "answer-question", key: 1, answer: "ja" },
                32,
            ),
        /Ongeldig antwoord/,
    );
    g.act(s.bram.id, { type: "answer-question", key: 1, answer: false }, 40);
    const round = g.game.round!;
    assert.equal((g.game.questions[0] as any).data.within, false);
    assert.equal(round.pendingKey, null);
    assert.equal(round.asked[0].late, true);
    // Te laat: volgens de standaardregels geen kaarten voor dit antwoord.
    assert.equal(round.offer, null);
    assert.equal(round.deck.length, 13);
});

test("kaarten kiezen: precies 'keep', rest weg; handlimiet", () => {
    const s = started();
    const g = run(s.game);
    const answer = (key: number, minute: number) => {
        g.act(s.anna.id, { type: "ask-question", key }, minute);
        g.act(
            s.bram.id,
            { type: "answer-question", key, answer: true },
            minute + 1,
        );
    };
    g.act(
        s.anna.id,
        {
            type: "set-questions",
            questions: [radius(1, 1), radius(2, 2), radius(3, 3)],
        },
        1,
    );
    answer(1, 31);
    const [first, second] = g.game.round!.offer!.cards;
    fails(
        () =>
            g.act(
                s.bram.id,
                { type: "keep-cards", cards: [first, second] },
                33,
            ),
        /precies 1/,
    );
    fails(
        () => g.act(s.anna.id, { type: "keep-cards", cards: [first] }, 33),
        /verstopteam/,
    );
    // Volgende vraag beantwoorden kan pas na kiezen.
    g.act(s.anna.id, { type: "ask-question", key: 2 }, 34);
    fails(
        () =>
            g.act(
                s.bram.id,
                { type: "answer-question", key: 2, answer: true },
                35,
            ),
        /Kies eerst/,
    );
    g.act(s.bram.id, { type: "keep-cards", cards: [first] }, 35);
    assert.deepEqual(g.game.round!.hand, [first]);
    assert.deepEqual(g.game.round!.discard, [second]);

    // Hand vol maken en controleren dat de limiet geldt.
    const full = {
        ...g.game,
        round: {
            ...g.game.round!,
            hand: ["a#1", "b#1", "c#1", "d#1", "e#1"],
        },
    };
    const h = run(full);
    h.act(s.bram.id, { type: "answer-question", key: 2, answer: true }, 36);
    const offered = h.game.round!.offer!.cards[0];
    fails(
        () => h.act(s.bram.id, { type: "keep-cards", cards: [offered] }, 37),
        /hand is vol.*1 kaart/,
    );
    h.act(s.bram.id, { type: "discard-card", card: "a#1" }, 37);
    h.act(s.bram.id, { type: "keep-cards", cards: [offered] }, 37);
    assert.equal(h.game.round!.hand.length, 5);
});

test("zelfde vraag met dezelfde waarde mag wel twee keer", () => {
    const s = started();
    const g = run(s.game);
    g.act(
        s.anna.id,
        { type: "set-questions", questions: [radius(1, 5), radius(2, 5)] },
        1,
    );
    g.act(s.anna.id, { type: "ask-question", key: 1 }, 31);
    g.act(s.bram.id, { type: "answer-question", key: 1, answer: true }, 32);
    g.act(s.anna.id, { type: "ask-question", key: 2 }, 33);
    assert.equal(g.game.round!.asked.length, 2);
});

test("hand en ontwerpvragen zijn alleen zichtbaar voor wie dat mag", () => {
    const s = started();
    const g = run(s.game);
    g.act(
        s.anna.id,
        { type: "set-questions", questions: [radius(1), radius(2, 2)] },
        1,
    );
    g.act(s.anna.id, { type: "ask-question", key: 1 }, 31);
    g.act(s.bram.id, { type: "answer-question", key: 1, answer: true }, 32);

    const hider = viewFor(g.game, s.bram.id);
    const seeker = viewFor(g.game, s.anna.id);
    assert.equal(hider.role, "hider");
    assert.equal(seeker.role, "seeker");
    assert.equal(hider.round!.offer!.cards!.length, 2);
    // Zoekers zien niet eens dat de verstoppers nog moeten kiezen.
    assert.equal(seeker.round!.offer, null);
    assert.ok(seeker.round!.log.every((e) => e.cards === null));
    assert.ok(!("deck" in seeker.round!));
    assert.ok(!("content" in seeker));
    // Verstopper ziet alleen de gestelde vraag
    assert.deepEqual(
        hider.questions.map((q: any) => q.key),
        [1],
    );
    assert.equal(seeker.questions.length, 2);
    // Kaarttekst alleen voor de verstopper
    assert.equal(typeof hider.round!.offer!.cards![0].title, "string");
    assert.doesNotMatch(JSON.stringify(seeker), /"title"/);
});

test("gevonden: zoekers melden, verstoppers bevestigen; dan rollen wisselen", () => {
    const s = started();
    const g = run(s.game);
    fails(() => g.act(s.anna.id, { type: "claim-found" }, 10), /verstoptijd/);
    g.act(s.anna.id, { type: "claim-found" }, 50);
    fails(() => g.act(s.anna.id, { type: "confirm-found" }, 51), /verstopteam/);
    g.act(s.bram.id, { type: "reject-found" }, 51);
    assert.equal(g.game.round!.foundClaim, null);
    g.act(s.anna.id, { type: "claim-found" }, 60);
    fails(() => g.act(s.host.id, { type: "next-round" }, 61), /niet afgelopen/);
    g.act(s.bram.id, { type: "confirm-found" }, 61);
    assert.equal(g.game.results[0].seekingMs, 30 * MIN);
    fails(
        () => g.act(s.anna.id, { type: "set-questions", questions: [] }, 62),
        /afgelopen/,
    );

    g.act(s.host.id, { type: "next-round" }, 65);
    const round = g.game.round!;
    assert.equal(round.number, 2);
    assert.equal(round.hiderTeamId, s.rood.id);
    assert.equal(round.deck.length, 13);
    assert.deepEqual(round.hand, []);
    assert.deepEqual(g.game.questions, []);
    assert.equal(viewFor(g.game, s.anna.id).role, "hider");
});

test("spelgrootte: verplicht kiezen als rules.json groottes kent", () => {
    // Zelfde opzet als started(), maar zonder te starten.
    let { game, player: host } = createGame("Host");
    const b = addPlayer(game, "Bram");
    game = b.game;
    const act = (who: string, action: object) =>
        (game = applyAction(game, who, action, { content, now: T0 }));
    act(host.id, { type: "create-team", name: "Rood" });
    act(b.player.id, { type: "create-team", name: "Blauw" });
    act(host.id, { type: "set-hider-team", teamId: game.teams[1].id });
    act(host.id, { type: "set-map", map: {} });
    fails(() => act(host.id, { type: "start" }), /spelgrootte/);
    fails(
        () => act(b.player.id, { type: "set-size", size: "large" }),
        /spelleider/,
    );
    act(host.id, { type: "set-size", size: "medium" });
    act(host.id, { type: "start" });
    // Voorbeeld: medium = 20 min verstoppen en hand 6, de rest algemeen
    assert.equal(game.round!.hidingEndsAt, T0 + 20 * MIN);
    assert.equal(game.content!.rules.handLimit, 6);
    assert.equal(game.content!.rules.categories.radius!.draw, 2);
    assert.ok(!("sizes" in game.content!.rules));
});

test("verstoptijd overslaan: verstoppers of spelleider, alleen tijdens verstoppen", () => {
    const s = started();
    const g = run(s.game);
    fails(() => g.act(s.anna.id, { type: "end-hiding" }, 5), /verstopteam/);
    g.act(s.bram.id, { type: "end-hiding" }, 5);
    assert.equal(g.game.round!.hidingEndsAt, T0 + 5 * MIN);
    fails(() => g.act(s.bram.id, { type: "end-hiding" }, 6), /al voorbij/);
    // Zoeken mag nu meteen
    g.act(s.anna.id, { type: "set-questions", questions: [radius(1)] }, 6);
    g.act(s.anna.id, { type: "ask-question", key: 1 }, 6);
});

test("uitbreidingen: per spel aan of uit; uit = kaarten niet in het deck", () => {
    let { game, player: host } = createGame("Host");
    const b = addPlayer(game, "Bram");
    game = b.game;
    const act = (who: string, action: object) =>
        (game = applyAction(game, who, action, { content, now: T0 }));
    act(host.id, { type: "create-team", name: "Rood" });
    act(b.player.id, { type: "create-team", name: "Blauw" });
    act(host.id, { type: "set-hider-team", teamId: game.teams[1].id });
    act(host.id, { type: "set-map", map: {} });
    act(host.id, { type: "set-size", size: "large" });
    fails(
        () =>
            act(b.player.id, {
                type: "set-expansion",
                expansion: "voorbeeld-uitbreiding",
                enabled: false,
            }),
        /spelleider/,
    );
    act(host.id, {
        type: "set-expansion",
        expansion: "voorbeeld-uitbreiding",
        enabled: false,
    });
    act(host.id, { type: "start" });
    // Zonder de uitbreiding: alleen de 6 basiskaarten
    assert.equal(game.round!.deck.length, 12);
    assert.ok(game.content!.cards.every((c) => !c.expansion));
});
