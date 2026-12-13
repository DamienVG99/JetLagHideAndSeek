import assert from "node:assert/strict";
import { cp, mkdtemp, readdir, readFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import { createServer } from "../src/server.ts";

const PASSWORD = "geheim-voor-de-test";
let server: Awaited<ReturnType<typeof createServer>>;
let base: string;
let dir: string;
const restored: any[] = [];

before(async () => {
    dir = await mkdtemp(join(tmpdir(), "jlhs-admin-"));
    await cp(new URL("../examples/", import.meta.url).pathname, dir, {
        recursive: true,
    });
    server = await createServer({
        dataDir: dir,
        adminPassword: PASSWORD,
        onRestore: (data) => {
            restored.push(data);
        },
    });
    await new Promise<void>((r) => server.http.listen(0, r));
    base = `http://127.0.0.1:${(server.http.address() as AddressInfo).port}`;
});
after(() => server.close());

const admin = async (
    path: string,
    init: {
        method?: string;
        body?: unknown;
        password?: string | null;
        ip?: string;
    } = {},
) => {
    const res = await fetch(base + path, {
        method: init.method ?? (init.body ? "POST" : "GET"),
        headers: {
            "Content-Type": "application/json",
            // Achter Traefik: niet "lokaal"
            "X-Forwarded-For": init.ip ?? "203.0.113.7",
            ...(init.password === null
                ? {}
                : { "X-Admin-Password": init.password ?? PASSWORD }),
        },
        body: init.body ? JSON.stringify(init.body) : undefined,
    });
    return { status: res.status, body: (await res.json()) as any };
};

test("zonder of met fout wachtwoord geen toegang", async () => {
    assert.equal(
        (await admin("/api/admin/status", { password: null })).status,
        401,
    );
    assert.equal(
        (await admin("/api/admin/status", { password: "fout" })).status,
        401,
    );
    assert.equal(
        (await admin("/api/content/reload", { method: "POST", password: null }))
            .status,
        401,
    );
    const ok = await admin("/api/admin/status");
    assert.equal(ok.status, 200);
    assert.equal(ok.body.content.ok, true);
    // Overpass is in de test niet ingesteld
    assert.equal(ok.body.overpass.configured, false);
});

test("bestanden lezen, controleren en opslaan met back-up", async () => {
    const current = await admin("/api/admin/files/rules.json");
    assert.equal(current.status, 200);
    const rules = JSON.parse(current.body.text);

    // Fout: niets opgeslagen, wel duidelijke fouten
    const broken = await admin("/api/admin/files/rules.json", {
        method: "PUT",
        body: { text: JSON.stringify({ ...rules, handLimit: -1 }) },
    });
    assert.equal(broken.status, 422);
    assert.match(broken.body.errors[0], /rules\.json: handLimit/);
    const notJson = await admin("/api/admin/files/cards.json", {
        method: "PUT",
        body: { text: "{ kapot" },
    });
    assert.match(notJson.body.errors[0], /geen geldige JSON/);
    assert.equal(
        JSON.parse(await readFile(join(dir, "rules.json"), "utf8")).handLimit,
        rules.handLimit,
    );

    // Alleen controleren
    const dry = await admin("/api/admin/files/rules.json", {
        method: "PUT",
        body: {
            text: JSON.stringify({ ...rules, handLimit: 7 }),
            dryRun: true,
        },
    });
    assert.equal(dry.body.ok, true);
    assert.equal(
        JSON.parse(await readFile(join(dir, "rules.json"), "utf8")).handLimit,
        rules.handLimit,
    );

    // Opslaan: oude versie in backups/, nieuwe ingelezen
    const saved = await admin("/api/admin/files/rules.json", {
        method: "PUT",
        body: { text: JSON.stringify({ ...rules, handLimit: 7 }) },
    });
    assert.equal(saved.status, 200);
    assert.equal(saved.body.content.ok, true);
    assert.equal(
        JSON.parse(await readFile(join(dir, "rules.json"), "utf8")).handLimit,
        7,
    );
    const backups = await readdir(join(dir, "backups"));
    assert.ok(backups.some((name) => name.startsWith("rules.json.")));

    assert.equal((await admin("/api/admin/files/geheim.txt")).status, 404);
    const example = await admin("/api/admin/examples/cards.json");
    assert.match(example.body.text, /Voorbeeld/);
});

test("spellen bekijken, verwijderen en opruimen", async () => {
    const created = await fetch(base + "/api/games", {
        method: "POST",
        body: JSON.stringify({ name: "Host" }),
    }).then((r) => r.json() as any);
    const code = created.game.code;
    const status = await admin("/api/admin/status");
    assert.ok(status.body.games.some((g: any) => g.code === code));
    const removed = await admin(`/api/admin/games/${code}`, {
        method: "DELETE",
    });
    assert.equal(removed.status, 200);
    const gone = await fetch(`${base}/api/games/${code}`, {
        headers: { Authorization: `Bearer ${created.token}` },
    });
    assert.equal(gone.status, 404);

    await fetch(base + "/api/games", {
        method: "POST",
        body: JSON.stringify({ name: "Nog een" }),
    });
    const purged = await admin("/api/admin/purge", { body: { days: 0 } });
    assert.ok(purged.body.removed >= 1);
});

test("na te veel foute pogingen even geblokkeerd", async () => {
    for (let i = 0; i < 10; i++) {
        await admin("/api/admin/status", { password: "fout" });
    }
    assert.equal((await admin("/api/admin/status")).status, 429);
});

test("fouten van telefoons komen samengevoegd op de beheerpagina", async () => {
    const report = (message: string) =>
        fetch(base + "/api/client-errors", {
            method: "POST",
            headers: { "X-Forwarded-For": "198.51.100.9" },
            body: JSON.stringify({
                message,
                stack: "at x (app.js:1:2)",
                page: "/",
            }),
        });
    assert.equal((await report("Boem")).status, 202);
    await report("Boem");
    await report("Iets anders");
    // Na het blokkeren in de vorige test: ander adres voor beheer
    const res = await fetch(base + "/api/admin/status", {
        headers: {
            "X-Admin-Password": PASSWORD,
            "X-Forwarded-For": "203.0.113.99",
        },
    });
    const body = (await res.json()) as any;
    const boem = body.clientErrors.find((e: any) => e.message === "Boem");
    assert.equal(boem.count, 2);
    assert.equal(body.clientErrors.length, 2);
});

test("back-ups maken, tonen en downloaden", async () => {
    const made = await admin("/api/admin/backups", {
        method: "POST",
        body: {},
        ip: "203.0.113.50",
    });
    assert.equal(made.status, 200);
    const list = await admin("/api/admin/backups", { ip: "203.0.113.50" });
    assert.ok(
        list.body.backups.some((b: any) => b.name === made.body.backup.name),
    );
    const file = await admin(`/api/admin/backups/${made.body.backup.name}`, {
        ip: "203.0.113.50",
    });
    assert.equal(file.status, 200);
    assert.ok(JSON.parse(file.body.text).files["games.sqlite"]);
    assert.equal(
        (
            await admin("/api/admin/backups/..%2Fcards.json", {
                ip: "203.0.113.50",
            })
        ).status,
        404,
    );
});

test("terugzetten: bevestiging, controle, extra back-up en herstart", async () => {
    const ip = "203.0.113.51";
    const made = await admin("/api/admin/backups", {
        method: "POST",
        body: {},
        ip,
    });
    const name = made.body.backup.name;
    const restore = (body: unknown) =>
        admin("/api/admin/backups/restore", { body, ip });

    assert.equal((await restore({ name })).status, 400); // geen bevestiging
    assert.equal(
        (await restore({ text: "geen json", confirm: true })).status,
        400,
    );
    assert.equal(
        (await restore({ name: "../cards.json", confirm: true })).status,
        404,
    );
    // Database die geen SQLite is
    const bad = JSON.stringify({
        format: 1,
        files: { "games.sqlite": Buffer.from("rommel").toString("base64") },
    });
    assert.equal((await restore({ text: bad, confirm: true })).status, 400);
    assert.equal(restored.length, 0);

    const before = (await admin("/api/admin/backups", { ip })).body.backups
        .length;
    const ok = await restore({ name, confirm: true });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.restarting, true);
    const after = (await admin("/api/admin/backups", { ip })).body.backups;
    assert.ok(after.some((b: any) => b.name === ok.body.safetyBackup));
    assert.ok(after.length >= before);
    await new Promise((r) => setTimeout(r, 700));
    assert.equal(restored.length, 1);
    assert.ok(restored[0].files["games.sqlite"]);
});
