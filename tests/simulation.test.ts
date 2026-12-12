import { describe, expect, test } from "vitest";

import { canSimulate, simulateQuestions } from "@/lib/simulation";
import { questionSchema } from "@/maps/schema";

const radius = (key: number, within: boolean, drag: boolean) =>
    questionSchema.parse({
        id: "radius",
        key,
        data: { lat: 52, lng: 5, radius: 1, unit: "kilometers", within, drag },
    });

const game = (asked: number[], role: "hider" | "seeker" = "seeker") =>
    ({
        status: "playing",
        role,
        round: {
            endedAt: null,
            asked: asked.map((key) => ({
                key,
                answeredAt: 1,
                vetoed: false,
            })),
        },
    }) as any;

describe("simulateQuestions", () => {
    test("vergelijkt beantwoorde vragen met het punt", async () => {
        const questions = [radius(1, true, false), radius(2, false, false)];
        const original = structuredClone(questions);
        // Punt vlakbij het midden: binnen de straal.
        const { questions: simulated, report } = await simulateQuestions(
            questions,
            { latitude: 52.001, longitude: 5 },
            game([1, 2]),
        );
        expect(report.matches).toBe(1);
        expect(report.conflicts.map((c) => c.key)).toEqual([2]);
        expect(report.conflicts[0].index).toBe(2);
        expect((simulated[1].data as any).within).toBe(true);
        // De echte vragen blijven ongewijzigd.
        expect(questions).toEqual(original);
    });

    test("nog niet gestelde vragen tellen mee op de kaart", async () => {
        const { questions: simulated, report } = await simulateQuestions(
            [radius(3, true, true)],
            { latitude: 53, longitude: 5 },
            game([]),
        );
        expect((simulated[0].data as any).within).toBe(false);
        expect(simulated[0].data.drag).toBe(false);
        expect(report).toEqual({ matches: 0, conflicts: [], unknown: 0 });
    });
});

describe("canSimulate", () => {
    test("alleen zoekers in een lopende ronde", () => {
        expect(canSimulate(game([]))).toBe(true);
        expect(canSimulate(game([], "hider"))).toBe(false);
        expect(canSimulate(null)).toBe(false);
    });
});
