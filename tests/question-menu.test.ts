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
        expect(presetSubject("matching", { type: "park" })).toBe(
            "matching:park",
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

describe("vragenmenu: vrije straal, niveau en metro", () => {
    it("vrije straal heeft geen vast onderwerp", () => {
        expect(presetSubject("radius", { free: true })).toBeNull();
    });
    it("zone- en grensvragen per niveau", () => {
        expect(presetSubject("matching", { type: "zone", adminLevel: 8 })).toBe(
            "matching:zone:8",
        );
        // Standaardniveau van de kaart-app voor zonevragen
        expect(presetSubject("matching", { type: "zone" })).toBe(
            "matching:zone:3",
        );
        expect(presetSubject("measuring", { type: "admin-measure" })).toBe(
            "measuring:admin-measure",
        );
        expect(
            presetSubject("measuring", { type: "coastline", adminLevel: 4 }),
        ).toBe("measuring:coastline");
    });
    it("nieuwe soorten staan in het menu", () => {
        expect(MENU_TYPES.matching()).toHaveProperty("same-street");
        expect(MENU_TYPES.matching()).toHaveProperty("same-landmass");
        expect(MENU_TYPES.measuring()).toHaveProperty("water");
        expect(MENU_TYPES.measuring()).toHaveProperty("sea-level");
    });
    it("metrolijnen staan in de tentacles-soorten", () => {
        expect(MENU_TYPES.tentacles()).toHaveProperty("metro_line");
    });
});
