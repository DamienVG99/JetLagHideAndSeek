import assert from "node:assert/strict";
import { test } from "node:test";

import { GameError } from "../src/errors.ts";
import { EN, pickLang, translate } from "../src/i18n.ts";

test("pickLang kiest de eerste bekende taal, standaard Nederlands", () => {
    assert.equal(pickLang("en-GB,en;q=0.9"), "en");
    assert.equal(pickLang("de-DE,nl;q=0.8"), "nl");
    assert.equal(pickLang("fr"), "nl");
    assert.equal(pickLang(undefined), "nl");
});

test("GameError vertaalt per taal, ook met parameters", () => {
    const error = new GameError("Kies precies {n} kaarten", 400, { n: 3 });
    assert.equal(error.text("nl"), "Kies precies 3 kaarten");
    assert.equal(error.text("en"), "Choose exactly 3 cards");
    assert.equal(
        translate("Je zit niet (meer) in dit spel", "en"),
        "You are not (or no longer) in this game",
    );
});

test("elke GameError-tekst in de code heeft een Engelse vertaling", async () => {
    const { readdir, readFile } = await import("node:fs/promises");
    const dir = new URL("../src/", import.meta.url);
    const missing: string[] = [];
    for (const file of await readdir(dir, { recursive: true })) {
        if (!file.endsWith(".ts")) continue;
        const source = await readFile(new URL(file, dir), "utf8");
        for (const m of source.matchAll(
            /new GameError\(\s*"((?:[^"\\]|\\.)*)"/g,
        )) {
            const text = JSON.parse(`"${m[1]}"`);
            if (!(text in EN)) missing.push(`${file}: ${text}`);
        }
    }
    assert.deepEqual(missing, []);
});
