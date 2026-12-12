// "Willekeurige vraag": de verstopper vervangt de open vraag door een
// willekeurige andere uit dezelfde categorie, op dezelfde plek.
import {
    matchingQuestionSchema,
    measuringQuestionSchema,
    questionSchema,
    tentacleQuestionSchema,
} from "@/maps/schema";

/** Alle letterlijke waarden in een zod-schema (unions, defaults, ...). */
const literalsOf = (schema: any): string[] => {
    const def = schema?._def;
    if (!def) return [];
    switch (def.typeName) {
        case "ZodLiteral":
            return [def.value];
        case "ZodUnion":
            return def.options.flatMap(literalsOf);
        case "ZodEnum":
            return def.values;
        case "ZodDefault":
        case "ZodOptional":
            return literalsOf(def.innerType);
        case "ZodEffects":
            return literalsOf(def.schema);
        default:
            return [];
    }
};

const fieldOptions = (union: any, field: string) => [
    ...new Set<string>(
        (union?._def?.options ?? []).flatMap((option: any) =>
            literalsOf(option?.shape?.[field]),
        ),
    ),
];

/** Welk veld de "soort" bepaalt, per categorie. */
const VARIANT: Record<string, { field: string; schema: any }> = {
    matching: { field: "type", schema: matchingQuestionSchema },
    measuring: { field: "type", schema: measuringQuestionSchema },
    tentacles: { field: "locationType", schema: tentacleQuestionSchema },
};

/** Radius, thermometer en foto: de server kiest de vervangende vraag zelf. */
export const serverPicks = (category: string) =>
    category === "radius" || category === "thermometer" || category === "photo";

export const canRandomize = (category: string) =>
    category in VARIANT || serverPicks(category);

/**
 * Een willekeurige andere vraag uit dezelfde categorie, of null als dat niet
 * kan. Eigen ("custom") vragen doen niet mee.
 */
export const randomizeQuestion = (question: any) => {
    const variant = VARIANT[question?.id];
    if (!variant) return null;
    const current = question.data?.[variant.field];
    const candidates = fieldOptions(variant.schema, variant.field)
        .filter((value) => value !== current && !value.startsWith("custom"))
        .map((value) =>
            questionSchema.safeParse({
                ...question,
                data: {
                    ...question.data,
                    [variant.field]: value,
                    // Antwoord van de oude vraag hoort er niet bij
                    location: false,
                    places: undefined,
                },
            }),
        )
        .filter((result) => result.success)
        .map((result) => result.data!);
    if (!candidates.length) return null;
    return candidates[Math.floor(Math.random() * candidates.length)];
};
