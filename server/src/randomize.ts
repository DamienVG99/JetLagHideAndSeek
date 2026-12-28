// Willekeurige vraag (randomize): de server kiest zelf een vervangende vraag
// waar de varianten niet in de app vastliggen (radius en thermometer).
import { randomInt } from "node:crypto";

import {
    WEATHER_METRICS,
    valueForSize,
    type GameSize,
    type PhotoQuestion,
    type Rules,
} from "./content.ts";
import { questionSubject, type AskedQuestion, type Round } from "./round.ts";

/** Categorieën waarvoor de server de vervangende vraag kiest. */
export const serverPicks = (category: string) => category === "radius";

const KM_PER_UNIT = { kilometers: 1, meters: 0.001, miles: 1.609344 };

/**
 * Thermometer: een andere afstand (km) uit het vragenmenu voor deze
 * spelgrootte, of null als er geen is. De zoekers beginnen dan opnieuw.
 */
export const pickThermometerDistanceKm = (
    rules: Rules,
    size: string,
    currentKm: number | undefined,
) => {
    const options = (rules.questionMenu?.thermometer ?? [])
        .filter((q) => !q.sizes || (q.sizes as string[]).includes(size))
        .map((q) => q.distance * KM_PER_UNIT[q.unit])
        .filter(
            (km) => currentKm === undefined || Math.abs(km - currentKm) > 1e-6,
        );
    return options.length ? options[randomInt(options.length)] : null;
};

/** Loot richting, afstand en kijkrichting voor een foto-vraag met `randomSpot`. */
export const rollSpot = (
    preset: PhotoQuestion | undefined,
    size: GameSize | null,
): AskedQuestion["spot"] => {
    if (!preset?.randomSpot) return undefined;
    const max = valueForSize(preset.randomSpot.max, size);
    const unit = preset.randomSpot.unit;
    const steps = randomInt(max + 1);
    return {
        direction: randomInt(1, 9),
        steps,
        unit,
        meters: Math.round(steps * 100 * (unit === "feet" ? 0.3048 : 1)),
        facing: randomInt(1, 9),
    };
};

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
    }
    return candidates.length ? candidates[randomInt(candidates.length)] : null;
};

/**
 * Een andere weer-vraag (soort) die deze ronde nog niet gesteld is, of null.
 * Zonder weer-menu in de regels komen alle soorten in aanmerking.
 */
export const pickWeatherMetric = (
    rules: Rules,
    round: Round,
    own: string | null,
) => {
    const asked = new Set(round.asked.map((q) => q.subject));
    const menu = rules.questionMenu?.weather ?? [];
    const metrics: string[] = menu.length
        ? menu.map((q) => q.metric)
        : [...WEATHER_METRICS];
    const candidates = metrics.filter(
        (m) => `weather:${m}` !== own && !asked.has(`weather:${m}`),
    );
    return candidates.length ? candidates[randomInt(candidates.length)] : null;
};
