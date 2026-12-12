import assert from "node:assert/strict";
import { mkdtemp, writeFile, cp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
    cardsFileSchema,
    checkFileText,
    formatIssues,
    loadContent,
    summarizeContent,
    valueForSize,
} from "../src/content.ts";

const examples = new URL("../examples/", import.meta.url).pathname;

test("de voorbeeldbestanden zijn geldig", async () => {
    const content = await loadContent(examples);
    assert.equal(content.ok, true, content.errors.join("\n"));
    const summary = summarizeContent(content);
    assert.equal(summary.deckSize, 13);
    // De samenvatting bevat geen kaartteksten
    assert.ok(!JSON.stringify(summary).includes("Verzonnen"));
});

test("fouten noemen bestand, plek en reden", async () => {
    const dir = await mkdtemp(join(tmpdir(), "jlhs-"));
    await cp(examples, dir, { recursive: true });
    await writeFile(
        join(dir, "cards.json"),
        JSON.stringify({
            cards: [
                {
                    id: "a",
                    type: "curse",
                    title: "x",
                    effect: { kind: "veto" },
                },
                {
                    id: "a",
                    type: "time-bonus",
                    title: "y",
                    effect: { kind: "time-bonus", minutes: 0 },
                },
            ],
        }),
    );
    await writeFile(
        join(dir, "rules.json"),
        JSON.stringify({ hidingMinutes: 10, handLimit: 3, categories: {} }),
    );
    const content = await loadContent(dir);
    assert.equal(content.ok, false);
    const text = content.errors.join("\n");
    assert.match(
        text,
        /cards\.json: cards\[0\]\.type: effect "veto" hoort bij type "powerup"/,
    );
    assert.match(text, /cards\.json: cards\[1\]\.id: id "a" komt al voor/);
    assert.match(text, /cards\.json: cards\[1\]\.effect\.minutes/);
    assert.match(text, /rules\.json: categories\.matching: ontbreekt/);
});

test("ontbrekende bestanden en kapotte JSON", async () => {
    const dir = await mkdtemp(join(tmpdir(), "jlhs-"));
    await writeFile(join(dir, "rules.json"), "{ kapot");
    const content = await loadContent(dir);
    assert.equal(content.ok, false);
    assert.match(content.errors.join("\n"), /cards\.json: bestand ontbreekt/);
    assert.match(content.errors.join("\n"), /rules\.json: geen geldige JSON/);
});

test("kaart met onbekende uitbreiding wordt geweigerd", () => {
    const result = cardsFileSchema.safeParse({
        cards: [
            {
                id: "a",
                type: "powerup",
                title: "A",
                expansion: "bestaat-niet",
                effect: { kind: "veto" },
            },
        ],
    });
    assert.equal(result.success, false);
    const issues = formatIssues("cards.json", result.error!);
    assert.match(
        issues.map((i) => i.nl).join("\n"),
        /cards\[0\]\.expansion: uitbreiding "bestaat-niet"/,
    );
    assert.match(
        issues.map((i) => i.en).join("\n"),
        /cards\[0\]\.expansion: expansion "bestaat-niet" is not in "expansions"/,
    );
});

test("straal van het verstopgebied: algemeen, per spelgrootte aan te passen", async () => {
    const { rulesSchema, rulesForSize } = await import("../src/content.ts");
    const rules = rulesSchema.parse({
        hidingMinutes: 30,
        hidingZone: { radius: 0.5, unit: "miles" },
        handLimit: 5,
        categories: Object.fromEntries(
            ["matching", "measuring", "radius", "thermometer", "tentacles"].map(
                (c) => [c, { draw: 1, keep: 1, answerMinutes: 5 }],
            ),
        ),
        sizes: { large: { hidingZone: { radius: 1, unit: "kilometers" } } },
    });
    assert.deepEqual(rulesForSize(rules, "small").hidingZone, {
        radius: 0.5,
        unit: "miles",
    });
    // Een grootte met een eigen straal gebruikt die.
    assert.deepEqual(rulesForSize(rules, "large").hidingZone, {
        radius: 1,
        unit: "kilometers",
    });
    assert.equal(
        rulesSchema.safeParse({
            ...rules,
            hidingZone: { radius: 1, unit: "feet" },
        }).success,
        false,
    );
});

test("validatiemeldingen komen in de gevraagde taal", () => {
    const text = JSON.stringify({ cards: [{ id: "x", count: "veel" }] });
    const nl = checkFileText("cards.json", text, "nl").join("\n");
    const en = checkFileText("cards.json", text, "en").join("\n");
    assert.match(nl, /Ongeldig type: verwacht number, gekregen string/);
    assert.match(en, /Invalid type: expected number, received string/);
    assert.match(checkFileText("rules.json", "{", "en")[0], /not valid JSON/);
    assert.match(
        checkFileText("rules.json", "{", "nl")[0],
        /geen geldige JSON/,
    );
});

test("tijdbonus: één getal of een getal per spelgrootte", () => {
    const parse = (minutes: unknown) =>
        cardsFileSchema.safeParse({
            cards: [
                {
                    id: "bonus",
                    type: "time-bonus",
                    title: "B",
                    effect: { kind: "time-bonus", minutes },
                },
            ],
        });
    // Oude notatie blijft werken.
    const oud = parse(5);
    assert.equal(oud.success, true);
    const perGrootte = parse({ small: 2, medium: 5, large: 9 });
    assert.equal(perGrootte.success, true);
    // Alle drie de groottes zijn verplicht en moeten positief zijn.
    assert.equal(parse({ small: 2, medium: 5 }).success, false);
    assert.equal(parse({ small: 2, medium: 0, large: 9 }).success, false);

    const waarde = { small: 2, medium: 5, large: 9 };
    assert.equal(valueForSize(waarde, "small"), 2);
    assert.equal(valueForSize(waarde, "large"), 9);
    assert.equal(valueForSize(waarde, null), 5);
    assert.equal(valueForSize(7, "small"), 7);
});

test("vragenmenu: vaste vragen per spelgrootte, dubbele foto-id's geweigerd", async () => {
    const { rulesForSize, rulesSchema } = await import("../src/content.ts");
    const base = {
        hidingMinutes: 30,
        handLimit: 4,
        categories: Object.fromEntries(
            [
                "matching",
                "measuring",
                "radius",
                "thermometer",
                "tentacles",
                "photo",
            ].map((c) => [c, { draw: 1, keep: 1, answerMinutes: 5 }]),
        ),
        sizes: { small: {}, large: {} },
    };
    const rules = rulesSchema.parse({
        ...base,
        questionMenu: {
            radius: [
                { radius: 1, unit: "kilometers" },
                { radius: 9, unit: "kilometers", sizes: ["large"] },
            ],
            matching: [{ type: "zone" }],
            photo: [{ id: "a", text: "A", sizes: ["small"] }],
        },
    });
    assert.equal(rules.questionMenu!.customPhoto, true);
    const small = rulesForSize(rules, "small").questionMenu!;
    assert.deepEqual(
        small.radius.map((r) => ("radius" in r ? r.radius : null)),
        [1],
    );
    assert.equal(small.photo.length, 1);
    const large = rulesForSize(rules, "large").questionMenu!;
    assert.deepEqual(
        large.radius.map((r) => ("radius" in r ? r.radius : null)),
        [1, 9],
    );
    assert.equal(large.photo.length, 0);
    assert.equal(large.matching.length, 1);
    assert.equal(
        rulesSchema.safeParse({
            ...base,
            questionMenu: {
                photo: [
                    { id: "a", text: "A" },
                    { id: "a", text: "B" },
                ],
            },
        }).success,
        false,
    );
});

test("per spelgrootte alleen de antwoordtijd van een categorie aanpassen", async () => {
    const { rulesForSize, rulesSchema } = await import("../src/content.ts");
    const base = {
        hidingMinutes: 30,
        handLimit: 4,
        categories: Object.fromEntries(
            [
                "matching",
                "measuring",
                "radius",
                "thermometer",
                "tentacles",
                "photo",
            ].map((c) => [c, { draw: 2, keep: 1, answerMinutes: 5 }]),
        ),
    };
    const rules = rulesSchema.parse({
        ...base,
        sizes: {
            small: {},
            large: { categories: { photo: { answerMinutes: 9 } } },
        },
    });
    assert.deepEqual(rulesForSize(rules, "large").categories.photo, {
        draw: 2,
        keep: 1,
        answerMinutes: 9,
    });
    assert.equal(
        rulesForSize(rules, "small").categories.photo!.answerMinutes,
        5,
    );
    assert.equal(
        rulesSchema.safeParse({
            ...base,
            sizes: { large: { categories: { photo: { keep: 3 } } } },
        }).success,
        false,
    );
});

test("vragenmenu: vrije straal, bestuurlijk niveau en metrolijnen", async () => {
    const { rulesSchema } = await import("../src/content.ts");
    const { questionSubject } = await import("../src/round.ts");
    const base = {
        hidingMinutes: 30,
        handLimit: 4,
        categories: Object.fromEntries(
            ["matching", "measuring", "radius", "thermometer", "tentacles"].map(
                (c) => [c, { draw: 1, keep: 1, answerMinutes: 5 }],
            ),
        ),
    };
    const rules = rulesSchema.parse({
        ...base,
        questionMenu: {
            radius: [{ free: true }, { radius: 2, unit: "kilometers" }],
            matching: [{ type: "zone", adminLevel: 8 }],
            measuring: [{ type: "admin-measure", adminLevel: 4 }],
            tentacles: [
                { locationType: "metro_line", radius: 9, unit: "kilometers" },
            ],
        },
    });
    assert.equal(rules.questionMenu!.radius.length, 2);
    for (const bad of [
        { radius: [{ free: false }] },
        { matching: [{ type: "zone", adminLevel: 11 }] },
    ]) {
        assert.equal(
            rulesSchema.safeParse({ ...base, questionMenu: bad }).success,
            false,
        );
    }
    // Zonevragen op verschillende niveaus zijn verschillende vragen
    const zone = (adminLevel?: number) => ({
        id: "matching",
        data: { type: "zone", ...(adminLevel ? { cat: { adminLevel } } : {}) },
    });
    assert.equal(questionSubject(zone(8)), "matching:zone:8");
    assert.notEqual(questionSubject(zone(8)), questionSubject(zone(4)));
    assert.equal(questionSubject(zone()), "matching:zone");
});
