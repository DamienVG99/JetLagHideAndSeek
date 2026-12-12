import { describe, expect, it } from "vitest";

import { MENU_TYPES, presetLabel, presetSubject } from "@/lib/question-menu";

describe("vragenmenu", () => {
    it("biedt geen eigen (getekende) soorten aan", () => {
        expect(MENU_TYPES.matching()).not.toHaveProperty("custom-zone");
        expect(MENU_TYPES.matching()).toHaveProperty("zone");
        expect(MENU_TYPES.measuring()).not.toHaveProperty("custom-measure");
        expect(MENU_TYPES.tentacles()).not.toHaveProperty("custom");
        expect(MENU_TYPES.tentacles()).toHaveProperty("museum");
    });

    it("onderwerp zoals de server het noteert", () => {
        expect(presetSubject("radius", { radius: 2, unit: "kilometers" })).toBe(
            "radius:2kilometers",
        );
        expect(
            presetSubject("tentacles", {
                locationType: "zoo",
                radius: 3,
                unit: "miles",
            }),
        ).toBe("tentacles:zoo:3miles");
        expect(presetSubject("matching", { type: "zone" })).toBe(
            "matching:zone",
        );
        expect(
            presetSubject("thermometer", { distance: 1, unit: "meters" }),
        ).toBeNull();
    });

    it("leesbare naam op de knop", () => {
        expect(
            presetLabel("thermometer", { distance: 500, unit: "meters" }),
        ).toContain("m");
        expect(presetLabel("measuring", { type: "onbekend" })).toBe("onbekend");
    });
});
