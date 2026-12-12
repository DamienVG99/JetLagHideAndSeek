import { describe, expect, test } from "vitest";

import { canRandomize, serverPicks, randomizeQuestion } from "@/lib/randomize";

describe("randomizeQuestion", () => {
    const cases = [
        { id: "matching", key: 1, data: { lat: 51, lng: 5, type: "airport" } },
        {
            id: "measuring",
            key: 2,
            data: { lat: 51, lng: 5, type: "coastline" },
        },
        {
            id: "tentacles",
            key: 3,
            data: {
                lat: 51,
                lng: 5,
                locationType: "zoo",
                radius: 1,
                unit: "miles",
            },
        },
    ];

    test.each(cases)("$id: another kind, same place and key", (question) => {
        for (let i = 0; i < 20; i++) {
            const result: any = randomizeQuestion(question);
            expect(result).not.toBeNull();
            expect(result.key).toBe(question.key);
            expect(result.id).toBe(question.id);
            expect(result.data.lat).toBe(51);
            const kind = result.data.type ?? result.data.locationType;
            expect(kind).not.toBe(
                (question.data as any).type ??
                    (question.data as any).locationType,
            );
            expect(String(kind).startsWith("custom")).toBe(false);
        }
    });

    test("radius and thermometer are picked by the server, not the app", () => {
        expect(canRandomize("radius")).toBe(true);
        expect(canRandomize("thermometer")).toBe(true);
        expect(serverPicks("radius")).toBe(true);
        expect(serverPicks("matching")).toBe(false);
        expect(
            randomizeQuestion({ id: "radius", key: 1, data: {} }),
        ).toBeNull();
    });
});
