// Willekeurige vraag (randomize): de server kiest zelf een vervangende vraag
// waar de varianten niet in de app vastliggen (radius en thermometer).
import { randomInt } from "node:crypto";

import type { Rules } from "./content.ts";
import { questionSubject, type Round } from "./round.ts";

/** Categorieën waarvoor de server de vervangende vraag kiest. */
export const serverPicks = (category: string) =>
    category === "radius" || category === "thermometer";

/**
 * Een andere vaste foto-vraag die deze ronde nog niet gesteld is, of null.
 * `own` is het onderwerp van de openstaande vraag (die telt niet).
 */
export const pickPhotoQuestion = (
    rules: Rules,
    round: Round,
    own: string | null,
) => {
    const asked = new Set(round.asked.map((q) => q.subject));
    const candidates = (rules.questionMenu?.photo ?? []).filter(
        (q) => `photo:${q.id}` !== own && !asked.has(`photo:${q.id}`),
    );
    return candidates.length ? candidates[randomInt(candidates.length)] : null;
};

/**
 * Een andere, nog niet gestelde vraag uit dezelfde categorie, of null als de
 * er geen kandidaat is. `consumed` is de sleutel van een lijstvraag die de
 * gekozen vraag overneemt (die verdwijnt dan uit de lijst).
 */
export const pickRandomQuestion = (
    rules: Rules,
    questions: any[],
    round: Round,
    key: number,
): { question: any; consumed?: number } | null => {
    const original = questions.find((q) => q?.key === key);
    if (!original) return null;
    const askedSubjects = new Set(
        round.asked.filter((q) => q.key !== key).map((q) => q.subject),
    );
    const own = questionSubject(original);
    let candidates: { question: any; consumed?: number }[] = [];
    if (original.id === "radius") {
        // Eigen lijst voor de randomize-kaart, anders de stralen uit het vragenmenu.
        const radii = rules.randomize?.radii.length
            ? rules.randomize.radii
            : (rules.questionMenu?.radius ?? []).flatMap((r) =>
                  "radius" in r ? [r] : [],
              );
        candidates = radii
            .map((r) => ({
                question: {
                    ...original,
                    data: { ...original.data, radius: r.radius, unit: r.unit },
                },
            }))
            .filter(({ question }) => {
                const s = questionSubject(question);
                return s !== own && !askedSubjects.has(s);
            });
    } else if (original.id === "thermometer") {
        // Een andere nog niet gestelde thermometervraag uit de lijst van de zoekers.
        const asked = new Set(round.asked.map((q) => q.key));
        candidates = questions
            .filter(
                (q) =>
                    q?.id === "thermometer" &&
                    q.key !== key &&
                    !asked.has(q.key),
            )
            .map((q) => ({ question: { ...q, key }, consumed: q.key }));
    }
    return candidates.length ? candidates[randomInt(candidates.length)] : null;
};
