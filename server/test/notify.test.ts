import assert from "node:assert/strict";
import { createECDH, randomBytes } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { Agent, createServer as createHttpsServer } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { loadContent } from "../src/content.ts";
import { addPlayer, applyAction, createGame, type Game } from "../src/game.ts";
import {
    createPush,
    gameEvents,
    recipients,
    timerEvents,
} from "../src/notify.ts";
import { Store } from "../src/store.ts";

const content = await loadContent(join(import.meta.dirname, "../examples"));
const MIN = 60_000;
const T0 = 1_000_000;

/** Anna zoekt (met de spelleider), Bram verstopt zich. */
const started = () => {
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
    act(a.player.id, { type: "join-team", teamId: game.teams[0].id });
    act(host.id, { type: "set-hider-team", teamId: game.teams[1].id });
    act(host.id, { type: "set-map", map: {} });
    act(host.id, { type: "set-size", size: "large" });
    const lobby = game;
    act(host.id, { type: "start" });
    game = { ...game, round: { ...game.round!, awaitingLock: false } };
    return {
        lobby,
        host: host.id,
        anna: a.player.id,
        bram: b.player.id,
        get game() {
            return game;
        },
        act,
    };
};

test("meldingen bij start, vraag, antwoord en gevonden", () => {
    const s = started();
    assert.equal(gameEvents(s.lobby, s.game)[0].title, "The game has started");

    s.act(s.anna, {
        type: "set-questions",
        questions: [{ id: "radius", key: 1, data: { radius: 1 } }],
    });
    let before: Game = s.game;
    s.act(s.anna, { type: "ask-question", key: 1 }, 31);
    const asked = gameEvents(before, s.game);
    assert.deepEqual(
        asked.map((n) => [n.to, n.title]),
        [["hiders", "New Radius question"]],
    );

    before = s.game;
    s.act(s.bram, { type: "answer-question", key: 1, answer: true }, 32);
    assert.equal(gameEvents(before, s.game)[0].to, "seekers");

    before = s.game;
    s.act(s.anna, { type: "claim-found" }, 40);
    assert.deepEqual(
        gameEvents(before, s.game).map((n) => n.to),
        ["hiders"],
    );
});

test("ontvangers: verstoppers, zoekers, zonder degene die het deed", () => {
    const s = started();
    assert.deepEqual(recipients(s.game, "hiders"), [s.bram]);
    assert.deepEqual(
        recipients(s.game, "seekers").sort(),
        [s.host, s.anna].sort(),
    );
    assert.equal(recipients(s.game, "all", s.anna).includes(s.anna), false);
});

test("klokken: einde verstoptijd en bijna te laat antwoorden", () => {
    const s = started();
    assert.deepEqual(
        timerEvents(s.game, T0 + 30 * MIN + 5_000).map((e) => e.title),
        ["Seeking starts now"],
    );
    // Lang geleden: niet meer melden (bijv. na een herstart)
    assert.deepEqual(timerEvents(s.game, T0 + 50 * MIN), []);

    s.act(s.anna, {
        type: "set-questions",
        questions: [{ id: "radius", key: 1, data: {} }],
    });
    s.act(s.anna, { type: "ask-question", key: 1 }, 40);
    // Antwoordtijd 5 min: na 4 min nog 1 minuut
    assert.deepEqual(
        timerEvents(s.game, T0 + 44 * MIN + 1_000).map((e) => [e.to, e.title]),
        [["hiders", "1 minute left to answer"]],
    );
});

test("een melding komt versleuteld aan bij de pushdienst", async () => {
    const received: { headers: any; body: Buffer }[] = [];
    // Lokale "pushdienst" met een zelfgemaakt certificaat
    const dir = await mkdtemp(join(tmpdir(), "jlhs-push-"));
    execFileSync(
        "openssl",
        [
            "req",
            "-x509",
            "-newkey",
            "ec",
            "-pkeyopt",
            "ec_paramgen_curve:prime256v1",
            "-nodes",
            "-subj",
            "/CN=127.0.0.1",
            "-addext",
            "subjectAltName=IP:127.0.0.1",
            "-days",
            "1",
            "-keyout",
            join(dir, "key.pem"),
            "-out",
            join(dir, "cert.pem"),
        ],
        { stdio: "ignore" },
    );
    const tls = {
        key: readFileSync(join(dir, "key.pem")),
        cert: readFileSync(join(dir, "cert.pem")),
    };
    const service = createHttpsServer(tls, (req, res) => {
        const chunks: Buffer[] = [];
        req.on("data", (c) => chunks.push(c));
        req.on("end", () => {
            received.push({
                headers: req.headers,
                body: Buffer.concat(chunks),
            });
            res.writeHead(201).end();
        });
    });
    await new Promise<void>((r) => service.listen(0, r));
    const port = (service.address() as AddressInfo).port;

    const store = new Store(dir);
    const push = await createPush(dir, store, "mailto:test@example.com", {
        agent: new Agent({ ca: tls.cert }),
        proxy: undefined,
    });
    try {
        const s = started();
        store.saveGame(s.game);
        const ecdh = createECDH("prime256v1");
        ecdh.generateKeys();
        store.savePushSubscription(s.game.code, s.bram, {
            endpoint: `https://127.0.0.1:${port}/push/abc`,
            keys: {
                p256dh: ecdh.getPublicKey().toString("base64url"),
                auth: randomBytes(16).toString("base64url"),
            },
        } as any);

        await push.send(s.game, { to: "hiders", title: "Test", tag: "t" });
        await push.send(s.game, {
            to: "seekers",
            title: "Niet voor Bram",
            tag: "t",
        });
        assert.equal(received.length, 1);
        assert.equal(received[0].headers["content-encoding"], "aes128gcm");
        assert.match(received[0].headers.authorization, /^vapid t=/);
        assert.doesNotMatch(received[0].body.toString("latin1"), /Test/);

        // Zelfde sleutels na een herstart
        const again = await createPush(dir, store, "mailto:test@example.com");
        assert.equal(again.publicKey, push.publicKey);
    } finally {
        store.close();
        service.close();
    }
});

test("meldingen in het Nederlands voor Nederlandse telefoons", async () => {
    const { localize } = await import("../src/notify.ts");
    assert.equal(localize("New Radius question", "nl"), "Nieuwe Radius-vraag");
    assert.equal(
        localize('The hiders played "Kaart X"', "nl"),
        'De verstoppers speelden "Kaart X"',
    );
    assert.equal(localize("Round 3", "nl"), "Ronde 3");
    assert.equal(localize("New Radius question", "en"), "New Radius question");
});
