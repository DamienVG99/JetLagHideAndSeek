// Gesimuleerd punt voor zoekers: "wat als de verstopper hier zit?".
// Het punt blijft op dit toestel (localStorage) en gaat nooit naar de server
// of naar medespelers; de verstopper kan het dus niet zien. Met het punt aan
// rekent de kaart elke vraag door alsof de verstopper daar zit, en vergelijkt
// de app dat met de echte antwoorden.
import { persistentAtom } from "@nanostores/persistent";
import { atom, computed } from "nanostores";

import { hiderifyQuestion } from "@/maps";
import type { Question, Questions } from "@/maps/schema";

import type { HiderPoint } from "./context";
import { gameState } from "./game-core";
import type { GameState } from "./game-types";

/** De plek van het gesimuleerde punt (ook als de simulatie uit staat). */
export const simulatedHider = persistentAtom<HiderPoint | null>(
    "simulatedHider",
    null,
    { encode: JSON.stringify, decode: JSON.parse },
);

/** true: kaart met gesimuleerd punt, false: actuele kaart. */
export const simulationOn = persistentAtom<boolean>("simulationOn", false, {
    encode: JSON.stringify,
    decode: JSON.parse,
});

/** Alleen zoekers in een lopende ronde; nooit het verstopteam. */
export const canSimulate = (game: GameState | null) =>
    !!game &&
    game.status === "playing" &&
    game.role === "seeker" &&
    !!game.round &&
    game.round.endedAt === null;

/** Het punt waartegen de kaart nu gerekend wordt, of null (actuele kaart). */
export const activeSimulation = computed(
    [simulationOn, simulatedHider, gameState],
    (on, point, game) => (on && point && canSimulate(game) ? point : null),
);

/** Veld met het antwoord, per soort vraag. */
export const ANSWER_FIELD: Record<string, string> = {
    radius: "within",
    thermometer: "warmer",
    matching: "same",
    measuring: "hiderCloser",
    tentacles: "location",
};

export type SimulationCheck = {
    key: number;
    /** Volgnummer in de ronde (1, 2, ...). */
    index: number;
    id: string;
    /** Het echte antwoord (vraagdata). */
    actual: any;
    /** Het antwoord als de verstopper op het punt zou zitten. */
    simulated: any;
};

export type SimulationReport = {
    /** Beantwoorde vragen die bij het punt passen. */
    matches: number;
    /** Beantwoorde vragen die niet bij het punt passen. */
    conflicts: SimulationCheck[];
    /** Vragen waarvan het antwoord niet uit te rekenen was. */
    unknown: number;
};

/** Uitkomst van de laatste kaartberekening met het punt (of null). */
export const simulationReport = atom<SimulationReport | null>(null);

const sameAnswer = (a: unknown, b: unknown) => {
    // Tentakels: vergelijk de plek op naam (of anders de hele feature).
    const name = (x: any) =>
        x && typeof x === "object"
            ? (x.properties?.name ?? JSON.stringify(x.geometry))
            : x;
    return name(a) === name(b);
};

/**
 * Kopie van de vragen met antwoorden alsof de verstopper op `point` zit.
 * Alle vragen tellen mee (ook nog niet gestelde), zodat de kaart laat zien
 * wat er overblijft. De vragen zelf (en dus de server) blijven onaangeroerd.
 */
export const simulateQuestions = async (
    questions: Questions,
    point: HiderPoint,
    game: GameState | null,
): Promise<{ questions: Questions; report: SimulationReport }> => {
    const asked = (game?.round?.asked ?? []).filter(
        (a) => a.answeredAt !== null && !a.vetoed,
    );
    const report: SimulationReport = { matches: 0, conflicts: [], unknown: 0 };
    const result: Question[] = [];

    for (const original of questions) {
        const question = structuredClone(original);
        const field = ANSWER_FIELD[question.id];
        const answered = asked.find((a) => a.key === question.key);
        let computed = false;
        if (field) {
            question.data.drag = true;
            try {
                await hiderifyQuestion(question, point);
                computed = true;
            } catch (error) {
                console.log("Could not simulate answer", error);
            }
        }
        // Als beantwoord tonen, ook in planning mode.
        question.data.drag = false;
        result.push(question);

        if (!answered || !field) continue;
        if (!computed) {
            report.unknown++;
            continue;
        }
        const actual = (original.data as any)[field];
        const simulated = (question.data as any)[field];
        if (sameAnswer(actual, simulated)) {
            report.matches++;
        } else {
            report.conflicts.push({
                key: question.key,
                index:
                    (game?.round?.asked ?? []).findIndex(
                        (a) => a.key === question.key,
                    ) + 1,
                id: question.id,
                actual: original.data,
                simulated: question.data,
            });
        }
    }

    return { questions: result, report };
};
