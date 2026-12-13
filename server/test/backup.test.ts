import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

import {
    createBackup,
    listBackups,
    parseBackup,
    pruneBackups,
    restoreBackup,
    verifyBackup,
} from "../src/backup.ts";
import { Store } from "../src/store.ts";

const setup = async () => {
    const dir = await mkdtemp(join(tmpdir(), "jlhs-backup-"));
    await cp(new URL("../examples/", import.meta.url).pathname, dir, {
        recursive: true,
    });
    const store = new Store(dir);
    store.createSession("ABCD", "p1");
    return { dir, store };
};

test("back-up bevat database en bestanden en is terug te zetten", async () => {
    const { dir, store } = await setup();
    const made = await createBackup(
        dir,
        store,
        new Date("2030-01-01T04:00:00Z"),
    );
    assert.match(made.name, /^backup-2030-01-01T04-00-00-000Z\.json$/);
    store.close();

    const target = await mkdtemp(join(tmpdir(), "jlhs-restore-"));
    const restored = await restoreBackup(
        join(dir, "backups", "data", made.name),
        target,
    );
    assert.ok(restored.includes("games.sqlite"));
    assert.ok(restored.includes("cards.json"));
    assert.equal(
        await readFile(join(target, "rules.json"), "utf8"),
        await readFile(join(dir, "rules.json"), "utf8"),
    );
    const db = new DatabaseSync(join(target, "games.sqlite"));
    const row = db.prepare("SELECT COUNT(*) AS n FROM sessions").get() as any;
    assert.equal(row.n, 1);
    db.close();
});

test("alleen de nieuwste back-ups blijven bewaard", async () => {
    const { dir, store } = await setup();
    for (let day = 1; day <= 5; day++) {
        await createBackup(dir, store, new Date(Date.UTC(2030, 0, day, 4)));
    }
    const removed = await pruneBackups(dir, 3);
    assert.equal(removed.length, 2);
    const names = (await listBackups(dir)).map((b) => b.name);
    assert.equal(names.length, 3);
    assert.match(names[0], /2030-01-05/);
    assert.match(names[2], /2030-01-03/);
    store.close();
});

test("terugzetten weigert een bestand dat geen back-up is", async () => {
    const dir = await mkdtemp(join(tmpdir(), "jlhs-bad-"));
    const file = join(dir, "x.json");
    await writeFile(file, '{"hallo":1}');
    await assert.rejects(restoreBackup(file, dir));
});

test("verifyBackup weigt een kapotte database af", async () => {
    const dir = await mkdtemp(join(tmpdir(), "jlhs-verify-"));
    const data = {
        format: 1,
        files: {
            "games.sqlite": Buffer.from("geen sqlite").toString("base64"),
        },
    };
    await assert.rejects(verifyBackup(data, dir));
    const { dir: dir2, store } = await setup();
    const made = await createBackup(dir2, store);
    const good = parseBackup(
        await readFile(join(dir2, "backups", "data", made.name), "utf8"),
    );
    await verifyBackup(good, dir);
    store.close();
});
