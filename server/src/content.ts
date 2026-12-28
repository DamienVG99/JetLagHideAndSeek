// Kaarten en spelregels. Die staan als bestanden op het server-volume (DATA_DIR),
// nooit in de repo: de repo en het Docker-image zijn openbaar.
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { z } from "zod";

import { type Lang, type Localized, both } from "./i18n.ts";
import { describeIssue } from "./issues.ts";

export const CARDS_FILE = "cards.json";
export const RULES_FILE = "rules.json";

/** Vraagcategorieën die de kaart-app kent; "photo" is optioneel. */
export const APP_CATEGORIES = [
    "matching",
    "measuring",
    "radius",
    "thermometer",
    "tentacles",
] as const;
/** Weer-vragen (alleen Expert mode) en foto-vragen staan niet in de kaart-app. */
export const CATEGORIES = [...APP_CATEGORIES, "photo", "weather"] as const;
/** Waar een weer-vraag over gaat; "hoger of lager" dan bij de zoekers. */
export const WEATHER_METRICS = [
    "temperature",
    "wind",
    "air-quality",
    "rain-chance",
    "humidity",
] as const;
export type WeatherMetric = (typeof WEATHER_METRICS)[number];
export type Category = (typeof CATEGORIES)[number];

const CARD_TYPES = ["time-bonus", "powerup", "curse"] as const;
const variableName = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]*$/);
const count = z.number().int().min(0);
const positive = z.number().positive();

export const GAME_SIZES = ["small", "medium", "large"] as const;
export type GameSize = (typeof GAME_SIZES)[number];

/**
 * Een waarde die per spelgrootte kan verschillen: één getal (geldt voor alle
 * groottes, de oude notatie) of een getal per grootte. Bruikbaar voor elk
 * veld dat van de spelgrootte afhangt; lees het uit met `valueForSize`.
 */
export const perSize = <T extends z.ZodTypeAny>(value: T) =>
    z.union([
        value,
        z
            .object({
                small: value,
                medium: value,
                large: value,
            })
            .strict(),
    ]);

/** De waarde voor een spelgrootte; zonder grootte (spel zonder groottes) geldt "medium". */
export const valueForSize = <T>(
    value: T | Record<GameSize, T>,
    size: GameSize | null,
): T =>
    typeof value === "object" && value !== null && "medium" in value
        ? (value as Record<GameSize, T>)[size ?? "medium"]
        : (value as T);

/** Soorten bewijs voor een opdracht. */
export const PROOFS = ["none", "photo", "video", "photo-or-video"] as const;
export type Proof = (typeof PROOFS)[number];

/**
 * Wat het kost om een curse te spelen (naast het effect). Wat de server kan
 * controleren (kaarten weggooien), controleert hij; de rest is een opdracht
 * die de verstoppers doen met foto- of videobewijs.
 */
export const castingCostSchema = z.discriminatedUnion("kind", [
    /** Gooi kaarten uit je hand weg, eventueel van één soort (bijv. een tijdbonus). */
    z
        .object({
            kind: z.literal("discard-cards"),
            count: perSize(z.number().int().min(1)),
            cardType: z.enum(["time-bonus", "powerup", "curse"]).optional(),
        })
        .strict(),
    /** Gooi je hele hand weg (eventueel behalve één soort kaarten, bijv. tijdbonussen). */
    z
        .object({
            kind: z.literal("discard-hand"),
            except: z.enum(["time-bonus", "powerup", "curse"]).optional(),
        })
        .strict(),
    /** Gooi tijdbonussen weg met samen minstens zoveel minuten (Expert mode). */
    z
        .object({
            kind: z.literal("discard-bonus-minutes"),
            minutes: perSize(positive),
        })
        .strict(),
    /** Gooi willekeurige kaarten uit je hand weg; de server kiest (Expert mode). */
    z
        .object({
            kind: z.literal("discard-random"),
            count: z.number().int().min(1).default(1),
        })
        .strict(),
    /** Je handlimiet gaat voor de rest van de ronde omlaag (Expert mode). */
    z
        .object({
            kind: z.literal("reduce-hand"),
            by: z.number().int().min(1).default(1),
        })
        .strict(),
    /** Er moeten minstens zoveel vragen beantwoord zijn deze ronde (Expert mode). */
    z
        .object({
            kind: z.literal("questions-answered"),
            min: z.number().int().min(1),
        })
        .strict(),
    /** Een opdracht van de verstoppers; de curse gaat pas in na het bewijs. */
    z
        .object({
            kind: z.literal("task"),
            proof: z.enum(PROOFS).default("photo"),
        })
        .strict(),
    /** Gooi een dobbelsteen; altijd met een video als bewijs. */
    z
        .object({
            kind: z.literal("dice"),
            sides: z.number().int().min(2).max(100).default(6),
            /** Bij welke uitkomst de curse geen effect heeft. */
            noEffect: z.enum(["even", "odd"]).default("even"),
        })
        .strict(),
    /** Voorwaarde voor de zoekers; de verstoppers bevestigen dat ze klopt. */
    z
        .object({
            kind: z.literal("seekers-condition"),
            /**
             * De voorwaarde in eigen woorden, bijv. "binnen {distance} van
             * water". `{distance}` wordt de afstand hieronder.
             */
            text: z.string().trim().min(1).max(300).optional(),
            /** Zoekers moeten minstens zover van de verstoppers zijn. */
            minDistanceKm: perSize(positive).optional(),
            /** Zoekers moeten binnen deze afstand zijn (van wat de tekst zegt). */
            maxDistanceKm: perSize(positive).optional(),
        })
        .strict(),
]);
export type CastingCost = z.infer<typeof castingCostSchema>;

/**
 * Wat een kaart doet. De server voert alleen deze effecten uit; de titel en
 * tekst van een kaart zijn voor de spelers.
 */
export const effectSchema = z.discriminatedUnion("kind", [
    z
        .object({
            kind: z.literal("time-bonus"),
            /** Minuten die bij de eindtijd opgeteld worden; per spelgrootte of voor alle groottes. */
            minutes: perSize(positive),
        })
        .strict(),
    /**
     * Willekeurige tijdbonus (Expert mode): bij het einde van de ronde gooit
     * de server `dice` dobbelstenen; de som maal `minutesPerPip` is de bonus.
     */
    z
        .object({
            kind: z.literal("time-bonus-random"),
            /** Minuten per gegooid oog; per spelgrootte of voor alle groottes. */
            minutesPerPip: perSize(positive),
            dice: z.number().int().min(1).max(10).default(1),
            sides: z.number().int().min(2).max(100).default(6),
        })
        .strict(),
    /**
     * Tijdbonus als percentage van de totale verstopttijd (zonder andere
     * bonussen). Telt aan het einde van de ronde; percentages stapelen niet:
     * alleen de hoogste in de hand telt.
     */
    z
        .object({
            kind: z.literal("time-bonus-percent"),
            percent: perSize(positive),
        })
        .strict(),
    /** Weiger de openstaande vraag. */
    z.object({ kind: z.literal("veto") }).strict(),
    /** Vervang de openstaande vraag door een willekeurige uit dezelfde categorie. */
    z.object({ kind: z.literal("randomize") }).strict(),
    /** Kopie van een andere kaart in je hand. */
    z.object({ kind: z.literal("duplicate") }).strict(),
    /** Verplaats je verstopplek. */
    z.object({ kind: z.literal("move") }).strict(),
    /**
     * Time trap: de verstoppers leggen de kaart op een halte (een geldige
     * verstopzone). Komt een zoeker daar langs, dan krijgen de verstoppers
     * meteen extra tijd. Hoe langer de val ligt, hoe meer hij waard is:
     * `minutes` + `growMinutes` per `growEveryMinutes` sinds het leggen.
     */
    z
        .object({
            kind: z.literal("time-trap"),
            /** Waarde direct na het leggen, in minuten. */
            minutes: perSize(positive),
            /** Extra minuten per stap (zonder: de waarde blijft gelijk). */
            growMinutes: perSize(positive).optional(),
            /** Lengte van een stap in minuten (verplicht met growMinutes). */
            growEveryMinutes: perSize(positive).optional(),
            /** Maximale waarde in minuten (zonder: onbegrensd). */
            maxMinutes: perSize(positive).optional(),
            /** Zoekers die zo dichtbij de halte komen, "passeren" haar. */
            triggerRadiusMeters: positive.default(75),
            /**
             * Zoekers moeten minstens zo snel gaan (km/u, uit hun posities)
             * om te "passeren": zo gaat een val niet af door te lopen. 0 =
             * snelheid telt niet; dan kan de verstopper het zelf melden.
             */
            minSpeedKmh: z.number().min(0).default(10),
            /** Na het terugdraaien van een onterecht afgaan gaat hij zoveel minuten niet opnieuw af. */
            rearmAfterMinutes: z.number().min(0).default(5),
        })
        .strict(),
    /** Gooi kaarten weg en trek nieuwe. */
    z
        .object({
            kind: z.literal("discard-draw"),
            discard: count,
            draw: count,
        })
        .strict(),
    /** Vergroot de handlimiet voor de rest van de ronde (stapelbaar), met eventueel nieuwe kaarten erbij. */
    z
        .object({
            kind: z.literal("expand-hand"),
            extra: z.number().int().positive(),
            /** Aantal kaarten dat je er meteen bij trekt (0 = geen). */
            draw: count.default(0),
        })
        .strict(),
    z
        .object({
            kind: z.literal("curse"),
            /** Hoe lang de curse loopt, in minuten (per spelgrootte of voor alle). */
            durationMinutes: perSize(positive).optional(),
            /**
             * Of de looptijd uit een getal van de kaart komt (`variables`),
             * bijv. "x1": dan staat die er maar op één plek, en de eenheid
             * hieronder zegt of het minuten of uren zijn.
             */
            durationVariable: variableName.optional(),
            durationUnit: z.enum(["minutes", "hours"]).default("minutes"),
            /** De volgende zoveel vragen zijn gratis: de verstopper trekt dan geen kaarten. */
            freeQuestions: z.number().int().min(1).optional(),
            /** Bij de volgende zoveel vragen trekt de verstopper extra kaarten (houden blijft gelijk). */
            extraDraw: z
                .object({
                    questions: z.number().int().min(1),
                    draw: z.number().int().min(1),
                })
                .strict()
                .optional(),
            /**
             * Er staat steeds één willekeurige vraagcategorie uit; de server
             * loot bij het spelen en opnieuw bij elke gestelde vraag.
             */
            randomDisabledCategory: z.boolean().default(false),
            /**
             * De verstoppers kiezen bij het spelen zoveel vragen uit
             * verschillende categorieën die de zoekers niet meer mogen stellen.
             */
            excludeQuestions: z.number().int().min(1).optional(),
            /** Na elk antwoord "nee" mogen de zoekers zoveel minuten geen vragen stellen (rest van de ronde). */
            banAfterNo: perSize(positive).optional(),
            /**
             * Voorwaardelijke curse (bijv. een gok van de zoekers): de
             * verstoppers melden of het gelukt is. Bij mislukken: een
             * vragenstop en/of kaarten trekken en houden.
             */
            resolution: z
                .object({
                    failBanMinutes: perSize(positive).optional(),
                    failDraw: count.optional(),
                    failKeep: count.optional(),
                })
                .strict()
                .optional(),
            /**
             * Geheime vraag: de verstoppers kiezen er één; stellen de zoekers
             * hem, dan begint pas de curse (looptijd hieronder), anders niet.
             */
            secretQuestion: z
                .object({ minutes: perSize(positive) })
                .strict()
                .optional(),
            /**
             * Tot een radar-hit mogen alleen deze categorieën gesteld worden;
             * radarvragen mogen herhaald (met `repeatReward`), een misser telt
             * niet mee. De curse eindigt bij het eerste antwoord "ja".
             */
            onlyCategories: z.array(z.enum(CATEGORIES)).min(1).optional(),
            repeatReward: z
                .object({ draw: count, keep: count })
                .strict()
                .optional(),
            /** Wijzigingen in wat de verstoppers krijgen, zolang de curse loopt. */
            rewardMods: z
                .array(
                    z
                        .object({
                            /** Alleen deze categorieën (leeg = alle). */
                            categories: z.array(z.enum(CATEGORIES)).optional(),
                            /** De verstoppers kiezen de categorie bij het spelen. */
                            chooseCategory: z.boolean().default(false),
                            excludeCategories: z
                                .array(z.enum(CATEGORIES))
                                .optional(),
                            extraDraw: count.optional(),
                            extraKeep: count.optional(),
                            /** Tijdbonussen houden zonder limiet (samen één gehouden kaart). */
                            unlimitedBonusKeep: z.boolean().default(false),
                            /** Na het antwoord mag er gedobbeld worden: dubbel bij `threshold` of hoger, anders niets. */
                            gamble: z
                                .object({
                                    threshold: z.number().int().min(1),
                                    sides: z.number().int().min(2).default(6),
                                })
                                .strict()
                                .optional(),
                            /** Vragen in deze categorieën zijn gratis. */
                            freeCategories: z
                                .array(z.enum(CATEGORIES))
                                .optional(),
                        })
                        .strict(),
                )
                .default([]),
            /** Handlimiet +n voor de rest van de ronde. */
            handBonus: z.number().int().min(1).optional(),
            /** Het deck bevat voor de rest van de ronde alleen deze soorten kaarten. */
            deckOnly: z.array(z.enum(CARD_TYPES)).optional(),
            /** De verstoppers kiezen een kaart uit het deck. */
            searchDeck: z.boolean().default(false),
            /** Zolang de curse loopt trekken en houden de verstoppers dit per halte (handmatig). */
            perStation: z
                .object({ draw: count, keep: count })
                .strict()
                .optional(),
            /** De curse blijft actief tot het einde van de ronde ("rest van je run"). */
            untilEndOfRound: z.boolean().default(false),
            /**
             * Bonus voor de verstoppers als de zoekers de curse overtreden
             * (verloren water, kapot ei, ...): een vast aantal minuten, of een
             * getal van de kaart. De verstoppers melden de overtreding in de app.
             */
            penaltyMinutes: perSize(positive).optional(),
            penaltyVariable: variableName.optional(),
            /** Zoekers mogen geen vragen stellen zolang hij loopt. */
            blocksQuestions: z.boolean().default(false),
            /** Zoekers moeten een opdracht voltooien (verstopper bevestigt). */
            requiresCompletion: z.boolean().default(false),
            /**
             * Bewijs dat de zoekers sturen als ze de opdracht voltooid hebben
             * (alleen met `requiresCompletion`); de verstoppers bekijken het.
             */
            completionProof: z.enum(PROOFS).default("none"),
        })
        .strict(),
]);
export type Effect = z.infer<typeof effectSchema>;

export const cardSchema = z
    .object({
        id: z
            .string()
            .regex(
                /^[a-z0-9][a-z0-9-]*$/,
                "alleen kleine letters, cijfers en streepjes",
            ),
        type: z.enum(CARD_TYPES),
        title: z.string().trim().min(1),
        text: z.string().default(""),
        /** Hoe vaak deze kaart in het deck zit. */
        count: z.number().int().min(1).default(1),
        effect: effectSchema,
        /** Bij welke uitbreiding de kaart hoort; leeg = basisspel. */
        expansion: z.string().optional(),
        /** De kaart mag niet gespeeld worden tijdens de endgame. */
        noEndgame: z.boolean().default(false),
        /** Wat het kost om de kaart te spelen. */
        cost: z
            .object({ discard: count.default(0) })
            .strict()
            .optional(),
        /** Alleen bij curses: de casting cost naast het effect. */
        castingCost: castingCostSchema.optional(),
        /**
         * Getallen per spelgrootte voor in de tekst: `{naam}` in `text` wordt
         * de waarde voor de gekozen spelgrootte.
         */
        variables: z
            .record(
                z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]*$/),
                perSize(positive),
            )
            .optional(),
    })
    .strict()
    .superRefine((card, ctx) => {
        const kind = card.effect.kind;
        const expected =
            kind === "time-bonus" ||
            kind === "time-bonus-percent" ||
            kind === "time-bonus-random"
                ? "time-bonus"
                : kind === "curse"
                  ? "curse"
                  : "powerup";
        if (
            card.effect.kind === "curse" &&
            card.effect.completionProof !== "none" &&
            !card.effect.requiresCompletion
        ) {
            ctx.addIssue({
                code: "custom",
                path: ["effect", "completionProof"],
                message: "bewijs van de zoekers kan alleen bij een opdracht",
            });
        }
        if (card.effect.kind === "curse") {
            const e = card.effect;
            const unknown = (name: string | undefined, field: string) => {
                if (name && !card.variables?.[name]) {
                    ctx.addIssue({
                        code: "custom",
                        path: ["effect", field],
                        message: 'getal "{name}" staat niet in "variables"',
                        params: { name },
                    });
                }
            };
            unknown(e.durationVariable, "durationVariable");
            unknown(e.penaltyVariable, "penaltyVariable");
            if (
                [
                    e.durationMinutes,
                    e.durationVariable,
                    e.untilEndOfRound || undefined,
                ].filter((v) => v !== undefined).length > 1
            ) {
                ctx.addIssue({
                    code: "custom",
                    path: ["effect", "durationMinutes"],
                    message:
                        "kies één van durationMinutes, durationVariable en untilEndOfRound",
                });
            }
            const changesRound =
                e.freeQuestions ||
                e.extraDraw ||
                e.randomDisabledCategory ||
                e.excludeQuestions;
            if (
                changesRound &&
                (card.castingCost?.kind === "task" ||
                    card.castingCost?.kind === "dice")
            ) {
                ctx.addIssue({
                    code: "custom",
                    path: ["castingCost"],
                    message:
                        "gratis vragen, extra trekken en vragen uitsluiten kunnen niet samen met een opdracht of dobbelsteen als casting cost",
                });
            }
            if (e.penaltyMinutes !== undefined && e.penaltyVariable) {
                ctx.addIssue({
                    code: "custom",
                    path: ["effect", "penaltyMinutes"],
                    message: "kies één van penaltyMinutes en penaltyVariable",
                });
            }
        }
        if (card.effect.kind === "time-trap") {
            const e = card.effect;
            if (
                (e.growMinutes === undefined) !==
                (e.growEveryMinutes === undefined)
            ) {
                ctx.addIssue({
                    code: "custom",
                    path: ["effect", "growMinutes"],
                    message: "growMinutes en growEveryMinutes horen bij elkaar",
                });
            }
        }
        if (card.castingCost && card.type !== "curse") {
            ctx.addIssue({
                code: "custom",
                path: ["castingCost"],
                message: "alleen curses hebben een casting cost",
            });
        }
        if (card.type !== expected) {
            ctx.addIssue({
                code: "custom",
                path: ["type"],
                message:
                    'effect "{kind}" hoort bij type "{expected}", niet "{type}"',
                params: { kind, expected, type: card.type },
            });
        }
    });
export type Card = z.infer<typeof cardSchema>;

const slugId = z
    .string()
    .regex(
        /^[a-z0-9][a-z0-9-]*$/,
        "alleen kleine letters, cijfers en streepjes",
    );

/** Uitbreiding van het spel: een eigen set kaarten die per spel aan/uit kan. */
export const expansionSchema = z
    .object({
        id: slugId,
        name: z.string().trim().min(1),
        /**
         * Expert mode: als deze uitbreiding aan staat, gelden de regels uit
         * `expert` in rules.json en vervalt het basisdeck zoals `removeBase`
         * zegt.
         */
        expert: z.boolean().default(false),
        /**
         * Kaarten van het basisspel die uit het deck gaan zolang deze
         * uitbreiding aan staat (bijv. alle curses, of tijdbonussen van een
         * bepaald aantal minuten).
         */
        removeBase: z
            .array(
                z
                    .object({
                        type: z.enum(CARD_TYPES),
                        /** Alleen tijdbonussen van dit aantal minuten (voor welke grootte dan ook). */
                        minutes: positive.optional(),
                    })
                    .strict(),
            )
            .default([]),
    })
    .strict();
export type Expansion = z.infer<typeof expansionSchema>;

export const cardsFileSchema = z
    .object({
        expansions: z.array(expansionSchema).default([]),
        cards: z.array(cardSchema).min(1),
    })
    .strict()
    .superRefine(({ cards, expansions }, ctx) => {
        const expansionIds = new Set<string>();
        expansions.forEach((expansion, i) => {
            if (expansionIds.has(expansion.id)) {
                ctx.addIssue({
                    code: "custom",
                    path: ["expansions", i, "id"],
                    message: 'id "{id}" komt al voor',
                    params: { id: expansion.id },
                });
            }
            expansionIds.add(expansion.id);
        });
        cards.forEach((card, i) => {
            if (card.expansion && !expansionIds.has(card.expansion)) {
                ctx.addIssue({
                    code: "custom",
                    path: ["cards", i, "expansion"],
                    message:
                        'uitbreiding "{expansion}" staat niet in "expansions"',
                    params: { expansion: card.expansion },
                });
            }
        });
        const seen = new Map<string, number>();
        cards.forEach((card, i) => {
            const first = seen.get(card.id);
            if (first !== undefined) {
                ctx.addIssue({
                    code: "custom",
                    path: ["cards", i, "id"],
                    message: 'id "{id}" komt al voor bij cards[{first}]',
                    params: { id: card.id, first },
                });
            } else {
                seen.set(card.id, i);
            }
        });
    });

const categoryRulesObject = z
    .object({
        /** Kaarten die de verstopper trekt na deze vraag. */
        draw: count,
        /** Waarvan hij er zoveel mag houden. */
        keep: count,
        /** Tijd om te antwoorden. */
        answerMinutes: positive,
        /**
         * Bij het antwoord "nee" (Expert mode: Matching, Radar, Thermometer)
         * trekt en houdt de verstopper dit in plaats van draw/keep.
         */
        noDraw: count.optional(),
        noKeep: count.optional(),
    })
    .strict();
const categoryRulesSchema = categoryRulesObject.superRefine((r, ctx) => {
    if (r.keep > r.draw) {
        ctx.addIssue({
            code: "custom",
            message: "keep mag niet groter zijn dan draw",
            path: ["keep"],
        });
    }
    if ((r.noDraw === undefined) !== (r.noKeep === undefined)) {
        ctx.addIssue({
            code: "custom",
            message: "noDraw en noKeep horen bij elkaar",
            path: ["noDraw"],
        });
    } else if (
        r.noDraw !== undefined &&
        r.noKeep !== undefined &&
        r.noKeep > r.noDraw
    ) {
        ctx.addIssue({
            code: "custom",
            message: "noKeep mag niet groter zijn dan noDraw",
            path: ["noKeep"],
        });
    }
});

/** Straal van het verstopgebied rond een station of halte. */
export const hidingZoneSchema = z
    .object({
        radius: positive,
        unit: z.enum(["miles", "kilometers", "meters"]),
    })
    .strict();

/** Wat per spelgrootte anders kan; de rest komt van de algemene regels. */
const sizeRulesSchema = z
    .object({
        hidingMinutes: positive.optional(),
        /** Straal van het verstopgebied voor deze grootte (leeg = de algemene). */
        hidingZone: hidingZoneSchema.optional(),
        handLimit: z.number().int().positive().optional(),
        uniqueQuestions: z.boolean().optional(),
        /** Per categorie alleen wat afwijkt, bijv. alleen de antwoordtijd. */
        categories: z
            .record(z.enum(CATEGORIES), categoryRulesObject.partial())
            .optional(),
    })
    .strict();

/** Gevolg als de verstoppers te laat antwoorden (instelbaar, uit het regelboek). */
export const lateAnswerSchema = z
    .object({
        /** De verstoptijd (de score) staat stil tot de vraag beantwoord is. */
        pauseHiderTime: z.boolean().default(true),
        /** De verstoppers krijgen geen kaarten voor een te laat antwoord. */
        noCards: z.boolean().default(true),
    })
    .strict();
export type LateAnswerRules = z.infer<typeof lateAnswerSchema>;

export const DEFAULT_LATE_ANSWER: LateAnswerRules = {
    pauseHiderTime: true,
    noCards: true,
};

/** Move-kaart: hoe lang de verstoppers krijgen om een nieuwe verstopplek te bereiken. */
export const moveRulesSchema = z
    .object({
        minutes: perSize(positive),
    })
    .strict();

/** Willekeurige vraag voor categorieën waarvan de varianten niet vastliggen in de app. */
export const randomizeRulesSchema = z
    .object({
        /** Stralen waaruit een willekeurige radiusvraag gekozen wordt. */
        radii: z
            .array(
                z
                    .object({
                        radius: positive,
                        unit: z.enum(["miles", "kilometers", "meters"]),
                    })
                    .strict(),
            )
            .default([]),
    })
    .strict();

const unit = z.enum(["miles", "kilometers", "meters"]);
const adminLevel = z.number().int().min(2).max(10);
/** Alleen bij deze spelgroottes (leeg = altijd). */
const presetSizes = z.array(z.enum(GAME_SIZES)).optional();

/** Een vooraf ingestelde foto-vraag. */
export const photoQuestionSchema = z
    .object({
        /** Vaste sleutel, zodat de server weet welke vraag al gesteld is. */
        id: z
            .string()
            .trim()
            .min(1)
            .max(60)
            .regex(/^[a-zA-Z0-9_-]+$/, "alleen letters, cijfers, - en _"),
        /** Waar de foto van moet zijn. */
        text: z.string().trim().min(1).max(200),
        sizes: presetSizes,
        /** Eigen antwoordtijd; anders die van de categorie "photo". */
        answerMinutes: perSize(positive).optional(),
        /** Soort bewijs: foto (standaard), video of een van beide. */
        proof: z.enum(["photo", "video", "photo-or-video"]).default("photo"),
        /** Aantal bestanden dat nodig is (bijv. drie bomen, elke halte). */
        count: z.number().int().min(1).max(20).default(1),
        /**
         * Willekeurige plek: de server loot een richting (1-8, N t/m NW) en een
         * afstand van 0 t/m `max` keer 100 `unit`; de verstopper maakt de foto
         * op die plek, vanaf de halte van het verstopgebied.
         */
        randomSpot: z
            .object({
                max: perSize(z.number().int().min(0).max(100)),
                unit: z.enum(["meters", "feet"]).default("meters"),
            })
            .strict()
            .optional(),
    })
    .strict();
export type PhotoQuestion = z.infer<typeof photoQuestionSchema>;

/**
 * Het vragenmenu: vaste vragen per categorie, die de zoekers in de app met
 * één tik toevoegen. Soorten (matching, measuring, tentacles) zijn de namen
 * uit de kaart-app; de beheerpagina biedt ze als keuzelijst aan.
 */
export const questionMenuSchema = z
    .object({
        radius: z
            .array(
                z.union([
                    z
                        .object({ radius: positive, unit, sizes: presetSizes })
                        .strict(),
                    /** Vrije keuze: de zoekers kiezen zelf de straal. */
                    z
                        .object({ free: z.literal(true), sizes: presetSizes })
                        .strict(),
                ]),
            )
            .max(100)
            .default([]),
        thermometer: z
            .array(
                z
                    .object({ distance: positive, unit, sizes: presetSizes })
                    .strict(),
            )
            .max(100)
            .default([]),
        tentacles: z
            .array(
                z
                    .object({
                        locationType: z.string().min(1).max(60),
                        radius: positive,
                        unit,
                        sizes: presetSizes,
                    })
                    .strict(),
            )
            .max(100)
            .default([]),
        matching: z
            .array(
                z
                    .object({
                        type: z.string().min(1).max(60),
                        /** Bestuurlijk niveau (OSM admin_level) voor zone- en grensvragen. */
                        adminLevel: adminLevel.optional(),
                        /** Extra decimalen bij lengte-/breedtegraad (klein en middel: 1). */
                        precision: z.number().int().min(0).max(3).optional(),
                        sizes: presetSizes,
                    })
                    .strict(),
            )
            .max(100)
            .default([]),
        measuring: z
            .array(
                z
                    .object({
                        type: z.string().min(1).max(60),
                        /** Bestuurlijk niveau (OSM admin_level) voor zone- en grensvragen. */
                        adminLevel: adminLevel.optional(),
                        sizes: presetSizes,
                    })
                    .strict(),
            )
            .max(100)
            .default([]),
        photo: z.array(photoQuestionSchema).max(200).default([]),
        /** Weer-vragen; leeg = alle soorten (temperatuur, wind, ...) mogen. */
        weather: z
            .array(
                z
                    .object({
                        metric: z.enum(WEATHER_METRICS),
                        sizes: presetSizes,
                    })
                    .strict(),
            )
            .max(20)
            .default([]),
        /** Zoekers mogen ook zelf een foto-vraag intypen. */
        customPhoto: z.boolean().default(true),
    })
    .strict()
    .superRefine((menu, ctx) => {
        const seen = new Set<string>();
        menu.photo.forEach((q, i) => {
            if (seen.has(q.id)) {
                ctx.addIssue({
                    code: "custom",
                    path: ["photo", i, "id"],
                    message: "dubbel",
                });
            }
            seen.add(q.id);
        });
    });
export type QuestionMenu = z.infer<typeof questionMenuSchema>;
const MENU_LISTS = [
    "radius",
    "thermometer",
    "tentacles",
    "matching",
    "measuring",
    "photo",
    "weather",
] as const;

/**
 * Expert mode (uitbreiding met `expert: true` in cards.json): afwijkingen op
 * de gewone regels. Alleen wat hier staat verandert; de getallen voert de
 * beheerder zelf in.
 */
export const expertRulesSchema = z
    .object({
        handLimit: z.number().int().positive().optional(),
        /** Per categorie alleen wat afwijkt; een nieuwe categorie (weer) moet volledig zijn. */
        categories: z
            .record(z.enum(CATEGORIES), categoryRulesObject.partial())
            .optional(),
        /** Categorieën die niet meer bestaan (bijv. measuring en tentacles). */
        removeCategories: z.array(z.enum(CATEGORIES)).default([]),
        /** Vervangt het vragenmenu (de lijsten per spelgrootte horen daar). */
        questionMenu: questionMenuSchema.optional(),
        /** Afwijkingen per spelgrootte, over die van de gewone regels heen. */
        sizes: z.record(z.enum(GAME_SIZES), sizeRulesSchema).optional(),
        /**
         * Endgame: de verstoppers mogen "kan niet beantwoorden" kiezen (en
         * krijgen toch kaarten), en de endgame stopt pas als alle zoekers
         * zoveel minuten buiten het verstopgebied zijn (zonder: meteen).
         */
        endgame: z
            .object({
                cannotAnswer: z.boolean().default(false),
                leaveAfterMinutes: positive.optional(),
            })
            .strict()
            .optional(),
        /** Vragen mogen niet opnieuw, tot alle vragen van de categorie gesteld zijn. */
        noRepeat: z.boolean().default(true),
        /**
         * Effecten van kaarten waarmee de verstoppers elke ronde beginnen
         * (de server haalt er per effect één uit het deck), bijv. "veto".
         */
        startingEffects: z
            .array(
                z.enum([
                    "veto",
                    "randomize",
                    "duplicate",
                    "move",
                    "discard-draw",
                    "expand-hand",
                ]),
            )
            .default([]),
    })
    .strict();
export type ExpertRules = z.infer<typeof expertRulesSchema>;

export const rulesSchema = z
    .object({
        hidingMinutes: positive,
        /**
         * Standaardstraal van het verstopgebied (per grootte aan te passen
         * onder `sizes`); de spelleider kan er per spel van afwijken in de
         * lobby. Leeg = de spelers stellen hem zelf in.
         */
        hidingZone: hidingZoneSchema.optional(),
        handLimit: z.number().int().positive(),
        /** Niet meer in gebruik: dezelfde vraag mag vaker (blijft staan voor oudere rules.json). */
        uniqueQuestions: z.boolean().default(false),
        /** Wat er gebeurt bij een te laat antwoord. */
        lateAnswer: lateAnswerSchema.default(DEFAULT_LATE_ANSWER),
        /** Move-kaart; zonder deze instelling kan een move-kaart niet gespeeld worden. */
        move: moveRulesSchema.optional(),
        /** Instellingen voor de willekeurige-vraagkaart. */
        randomize: randomizeRulesSchema.optional(),
        categories: z.record(z.enum(CATEGORIES), categoryRulesSchema),
        /** Vaste vragen in het vragenmenu van de zoekers. */
        questionMenu: questionMenuSchema.optional(),
        /** Afwijkingen per spelgrootte; de spelleider kiest de grootte. */
        sizes: z.record(z.enum(GAME_SIZES), sizeRulesSchema).optional(),
        /** Regels voor Expert mode (zie `expert` bij de uitbreidingen). */
        expert: expertRulesSchema.optional(),
    })
    .strict()
    .superRefine((rules, ctx) => {
        if (rules.expert) {
            const merged = mergeCategories(rules, rules.expert);
            for (const [name, value] of Object.entries(merged)) {
                const parsed = categoryRulesSchema.safeParse(value);
                if (!parsed.success) {
                    for (const issue of parsed.error.issues) {
                        ctx.addIssue({
                            code: "custom",
                            path: ["expert", "categories", name, ...issue.path],
                            message: issue.message,
                        });
                    }
                }
            }
        }
        for (const category of APP_CATEGORIES) {
            if (!rules.categories[category]) {
                ctx.addIssue({
                    code: "custom",
                    path: ["categories", category],
                    message: "ontbreekt",
                });
            }
        }
        for (const [size, sizeRules] of Object.entries(rules.sizes ?? {})) {
            for (const [name, changes] of Object.entries(
                sizeRules.categories ?? {},
            )) {
                const general = rules.categories[name as Category];
                const path = ["sizes", size, "categories", name];
                if (!general) {
                    ctx.addIssue({
                        code: "custom",
                        path,
                        message: "staat niet in de algemene categorieën",
                    });
                } else if (
                    (changes.keep ?? general.keep) >
                    (changes.draw ?? general.draw)
                ) {
                    ctx.addIssue({
                        code: "custom",
                        path: [...path, "keep"],
                        message: "keep mag niet groter zijn dan draw",
                    });
                }
            }
        }
        if (rules.questionMenu?.photo.length && !rules.categories.photo) {
            ctx.addIssue({
                code: "custom",
                path: ["categories", "photo"],
                message: "nodig voor foto-vragen",
            });
        }
    });
export type Rules = z.infer<typeof rulesSchema>;

const mergeCategories = (
    rules: Pick<Rules, "categories">,
    expert: Pick<ExpertRules, "categories" | "removeCategories">,
) => {
    const merged: Record<string, unknown> = { ...rules.categories };
    for (const [name, changes] of Object.entries(expert.categories ?? {})) {
        merged[name] = { ...(merged[name] as object), ...changes };
    }
    for (const name of expert.removeCategories) delete merged[name];
    return merged as Rules["categories"];
};

/**
 * De regels van Expert mode: de gewone regels met `expert` erover. Het
 * resultaat blijft `expert` bevatten (voor startkaarten en dergelijke).
 */
export const applyExpert = (rules: Rules): Rules => {
    const expert = rules.expert;
    if (!expert) return rules;
    const categories = mergeCategories(rules, expert);
    const sizes: Rules["sizes"] = { ...rules.sizes };
    for (const [size, changes] of Object.entries(expert.sizes ?? {})) {
        const base = sizes[size as GameSize] ?? {};
        sizes[size as GameSize] = {
            ...base,
            ...changes,
            categories: Object.fromEntries(
                [
                    ...Object.entries(base.categories ?? {}),
                    ...Object.entries(changes.categories ?? {}),
                ].filter(
                    ([name]) =>
                        !expert.removeCategories.includes(name as Category),
                ),
            ),
        };
    }
    const menu = expert.questionMenu ?? rules.questionMenu;
    return {
        ...rules,
        handLimit: expert.handLimit ?? rules.handLimit,
        categories,
        ...(menu
            ? {
                  questionMenu: {
                      ...menu,
                      ...Object.fromEntries(
                          expert.removeCategories
                              .filter((c) => c in menu)
                              .map((c) => [c, []]),
                      ),
                  },
              }
            : {}),
        ...(Object.keys(sizes).length ? { sizes } : {}),
    };
};

/** Welke kaarten het basisspel en de uitbreidingen aan het deck geven (Expert mode haalt basiskaarten weg). */
export const deckCards = (
    cards: Card[],
    expansions: Expansion[],
    disabled: string[],
    size: GameSize | null,
) => {
    const active = expansions.filter((e) => !disabled.includes(e.id));
    const removals = active.flatMap((e) => e.removeBase);
    const kept = cards.filter((card) => {
        if (card.expansion) return !disabled.includes(card.expansion);
        return !removals.some(
            (r) =>
                r.type === card.type &&
                (r.minutes === undefined ||
                    (card.effect.kind === "time-bonus" &&
                        valueForSize(card.effect.minutes, size) === r.minutes)),
        );
    });
    return { cards: kept, expert: active.some((e) => e.expert) };
};

/** Spelgroottes die in rules.json staan (leeg = geen keuze). */
export const sizesOf = (rules: Rules) =>
    GAME_SIZES.filter((size) => rules.sizes?.[size]);

/** De regels voor één spelgrootte: algemene regels met de afwijkingen erover. */
export const rulesForSize = (rules: Rules, size: GameSize | null): Rules => {
    const { sizes, ...base } = rules;
    const found = size ? sizes?.[size] : undefined;
    // Vaste vragen die niet bij deze spelgrootte horen, vallen weg.
    if (size && base.questionMenu) {
        const menu = { ...base.questionMenu };
        for (const list of MENU_LISTS) {
            (menu as any)[list] = (
                menu[list] as { sizes?: GameSize[] }[]
            ).filter((q) => !q.sizes?.length || q.sizes.includes(size));
        }
        base.questionMenu = menu;
    }
    if (!found) return base;
    const categories = { ...base.categories };
    for (const [name, changes] of Object.entries(found.categories ?? {})) {
        const category = name as Category;
        if (!categories[category]) continue;
        categories[category] = { ...categories[category]!, ...changes };
    }
    return { ...base, ...found, categories } as Rules;
};

export type Content =
    | {
          ok: true;
          cards: Card[];
          expansions: Expansion[];
          rules: Rules;
          errors: [];
          loadedAt: number;
      }
    | {
          ok: false;
          /** Nederlandse meldingen (logs, CLI, tests). */
          errors: string[];
          /** Dezelfde meldingen in beide talen, voor de beheerpagina. */
          issues: Localized[];
          loadedAt: number;
      };

const formatPath = (path: (string | number)[]) =>
    path
        .map((p, i) =>
            typeof p === "number" ? `[${p}]` : i === 0 ? p : `.${p}`,
        )
        .join("");

/** Zod-fouten als leesbare regels, bijv. `cards.json: cards[3].effect.minutes: ...` */
export const formatIssues = (file: string, error: z.ZodError): Localized[] =>
    error.issues.map((issue) => {
        const where = formatPath(issue.path);
        const text = describeIssue(issue);
        const prefix = `${file}: ${where ? `${where}: ` : ""}`;
        return { nl: prefix + text.nl, en: prefix + text.en };
    });

const readJson = async (dir: string, file: string) => {
    let text: string;
    try {
        text = await readFile(join(dir, file), "utf8");
    } catch (e: any) {
        if (e?.code === "ENOENT") {
            return {
                error: both("{file}: bestand ontbreekt in {dir}", {
                    file,
                    dir,
                }),
            };
        }
        return {
            error: both("{file}: kan niet gelezen worden ({reason})", {
                file,
                reason: e?.message,
            }),
        };
    }
    try {
        return { data: JSON.parse(text) as unknown };
    } catch (e: any) {
        return {
            error: both("{file}: geen geldige JSON ({reason})", {
                file,
                reason: e?.message,
            }),
        };
    }
};

/**
 * Controleert de tekst van één bestand (beheerpagina) en geeft de fouten in
 * taal `lang`; lege lijst = goed.
 */
export const checkFileText = (
    file: typeof CARDS_FILE | typeof RULES_FILE,
    text: string,
    lang: Lang = "nl",
): string[] => {
    let data: unknown;
    try {
        data = JSON.parse(text);
    } catch (e: any) {
        return [
            both("{file}: geen geldige JSON ({reason})", {
                file,
                reason: e?.message,
            })[lang],
        ];
    }
    const schema = file === CARDS_FILE ? cardsFileSchema : rulesSchema;
    const parsed = schema.safeParse(data);
    return parsed.success
        ? []
        : formatIssues(file, parsed.error).map((issue) => issue[lang]);
};

/** Leest en controleert cards.json en rules.json uit `dir`. */
export const loadContent = async (dir: string): Promise<Content> => {
    const issues: Localized[] = [];
    const loadedAt = Date.now();

    const cardsJson = await readJson(dir, CARDS_FILE);
    const rulesJson = await readJson(dir, RULES_FILE);

    let cards: Card[] | undefined;
    let expansions: Expansion[] = [];
    if ("error" in cardsJson) {
        issues.push(cardsJson.error!);
    } else {
        const parsed = cardsFileSchema.safeParse(cardsJson.data);
        if (parsed.success) {
            cards = parsed.data.cards;
            expansions = parsed.data.expansions;
        } else issues.push(...formatIssues(CARDS_FILE, parsed.error));
    }

    let rules: Rules | undefined;
    if ("error" in rulesJson) {
        issues.push(rulesJson.error!);
    } else {
        const parsed = rulesSchema.safeParse(rulesJson.data);
        if (parsed.success) rules = parsed.data;
        else issues.push(...formatIssues(RULES_FILE, parsed.error));
    }

    if (issues.length || !cards || !rules) {
        return {
            ok: false,
            errors: issues.map((issue) => issue.nl),
            issues,
            loadedAt,
        };
    }
    return { ok: true, cards, expansions, rules, errors: [], loadedAt };
};

/** Samenvatting zonder kaartteksten, voor de app en de beheerpagina. */
export const summarizeContent = (content: Content, lang: Lang = "nl") => {
    if (!content.ok) {
        return {
            ok: false,
            errors: content.issues.map((issue) => issue[lang]),
            loadedAt: content.loadedAt,
        };
    }
    const byType: Record<string, number> = {};
    for (const card of content.cards) {
        byType[card.type] = (byType[card.type] ?? 0) + card.count;
    }
    return {
        ok: true,
        errors: [],
        loadedAt: content.loadedAt,
        deckSize: content.cards.reduce((n, c) => n + c.count, 0),
        baseDeckSize: content.cards
            .filter((c) => !c.expansion)
            .reduce((n, c) => n + c.count, 0),
        expansions: content.expansions.map((expansion) => ({
            ...expansion,
            cards: content.cards
                .filter((c) => c.expansion === expansion.id)
                .reduce((n, c) => n + c.count, 0),
        })),
        uniqueCards: content.cards.length,
        byType,
        categories: Object.keys(content.rules.categories),
        /** Aantal vaste vragen in het vragenmenu, per categorie. */
        questionMenu: Object.fromEntries(
            MENU_LISTS.map((list) => [
                list,
                content.rules.questionMenu?.[list].length ?? 0,
            ]),
        ),
        /** Standaardstraal voor nieuwe spellen (de lobby toont hem). */
        hidingZone: content.rules.hidingZone ?? null,
        sizes: sizesOf(content.rules).map((size) => {
            const rules = rulesForSize(content.rules, size);
            return {
                size,
                hidingMinutes: rules.hidingMinutes,
                hidingZone: rules.hidingZone ?? null,
            };
        }),
    };
};

/** De tekst van een kaart met `{naam}` vervangen door de waarde voor de spelgrootte. */
export const cardText = (card: Card, size: GameSize | null) =>
    card.text.replace(/\{([a-zA-Z][a-zA-Z0-9_]*)\}/g, (whole, name) => {
        const value = card.variables?.[name];
        return value === undefined ? whole : String(valueForSize(value, size));
    });

/** Looptijd van een curse in minuten (undefined = geen vaste looptijd). */
export const curseDurationMinutes = (card: Card, size: GameSize | null) => {
    const e = card.effect;
    if (e.kind !== "curse") return undefined;
    if (e.durationVariable) {
        const value = card.variables?.[e.durationVariable];
        return value === undefined
            ? undefined
            : valueForSize(value, size) * (e.durationUnit === "hours" ? 60 : 1);
    }
    return e.durationMinutes === undefined
        ? undefined
        : valueForSize(e.durationMinutes, size);
};

/** Bonusminuten voor de verstoppers bij een overtreding van een curse. */
export const cursePenaltyMinutes = (card: Card, size: GameSize | null) => {
    const e = card.effect;
    if (e.kind !== "curse") return undefined;
    const value = e.penaltyVariable
        ? card.variables?.[e.penaltyVariable]
        : e.penaltyMinutes;
    return value === undefined ? undefined : valueForSize(value, size);
};

/** De casting cost met de getallen voor de spelgrootte (voor spelers en server). */
export const resolveCastingCost = (cost: CastingCost, size: GameSize | null) =>
    cost.kind === "discard-cards"
        ? { ...cost, count: valueForSize(cost.count, size) }
        : cost.kind === "discard-bonus-minutes"
          ? { ...cost, minutes: valueForSize(cost.minutes, size) }
          : cost.kind === "seekers-condition"
            ? {
                  ...cost,
                  minDistanceKm:
                      cost.minDistanceKm === undefined
                          ? undefined
                          : valueForSize(cost.minDistanceKm, size),
                  maxDistanceKm:
                      cost.maxDistanceKm === undefined
                          ? undefined
                          : valueForSize(cost.maxDistanceKm, size),
              }
            : cost;
export type ResolvedCastingCost = ReturnType<typeof resolveCastingCost>;
