// De tutorial moet in beide talen compleet zijn en mag alleen bestaande
// plekken in de app aanwijzen.
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import nl from "@/i18n/nl.json";
import { topics } from "@/lib/tutorial-topics";

const ids = (source: string) =>
    new Set(
        [...source.matchAll(/data-tutorial-id=(?:"|\{`)([^"`$]+)/g)].map(
            (m) => m[1],
        ),
    );

describe("tutorial", () => {
    const all = topics();

    it("heeft unieke onderwerpen met stappen", () => {
        expect(new Set(all.map((topic) => topic.id)).size).toBe(all.length);
        for (const topic of all) expect(topic.steps.length).toBeGreaterThan(0);
    });

    it("heeft voor elke tekst een Nederlandse vertaling", () => {
        const texts = all.flatMap((topic) => [
            topic.title,
            topic.summary,
            ...topic.steps.flatMap((step) => [
                step.title,
                ...step.body,
                ...(step.bullets ?? []),
            ]),
        ]);
        const missing = texts.filter(
            (text) => !(text in (nl as Record<string, string>)),
        );
        expect(missing).toEqual([]);
    });

    it("wijst alleen elementen aan die in de app bestaan", () => {
        const dir = new URL("../src/", import.meta.url).pathname;
        const files = [
            "components/GameDialog.tsx",
            "components/GameHud.tsx",
            "components/OptionDrawers.tsx",
            "components/PlacePicker.tsx",
            "components/QuestionSidebar.tsx",
            "components/AdminPanel.tsx",
            "components/ZonePlanner.tsx",
            "components/TeamLayers.tsx",
            "pages/index.astro",
        ];
        const known = new Set<string>();
        for (const file of files)
            for (const id of ids(readFileSync(dir + file, "utf8")))
                known.add(id);
        // Tabbladen van /admin hebben een afgeleide naam
        for (const tab of ["cards", "rules", "games", "backups", "errors"])
            known.add(`admin-tab-${tab}`);
        const unknown = all
            .flatMap((topic) => topic.steps)
            .map((step) => step.target)
            .filter(
                (target): target is string => !!target && !known.has(target),
            );
        expect(unknown).toEqual([]);
    });

    it("toont zoekers geen onderwerp met geheimen van de verstoppers", () => {
        const secret = all.filter((topic) => topic.hiderOnly);
        expect(secret.map((topic) => topic.id)).toContain("cards");
        expect(secret.every((topic) => topic.roles.includes("hider"))).toBe(
            true,
        );
    });
});
