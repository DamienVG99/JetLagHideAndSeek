// Kaarten en spelregels. Die staan als bestanden op het server-volume (DATA_DIR),
// nooit in de repo: de repo en het Docker-image zijn openbaar.
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { z } from "zod";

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
export const CATEGORIES = [...APP_CATEGORIES, "photo"] as const;
export type Category = (typeof CATEGORIES)[number];

const count = z.number().int().min(0);
const positive = z.number().positive();

/**
 * Wat een kaart doet. De server voert alleen deze effecten uit; de titel en
 * tekst van een kaart zijn voor de spelers.
 */
export const effectSchema = z.discriminatedUnion("kind", [
    z
        .object({
            kind: z.literal("time-bonus"),
            /** Minuten die bij de eindtijd opgeteld worden. */
            minutes: positive,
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
    /** Gooi kaarten weg en trek nieuwe. */
    z
        .object({
            kind: z.literal("discard-draw"),
            discard: count,
            draw: count,
        })
        .strict(),
    /** Vergroot de handlimiet. */
    z
        .object({
            kind: z.literal("expand-hand"),
            extra: z.number().int().positive(),
        })
        .strict(),
    z
        .object({
            kind: z.literal("curse"),
            /** Hoe lang de curse loopt; leeg = tot hij voltooid is. */
            durationMinutes: positive.optional(),
            /** Zoekers mogen geen vragen stellen zolang hij loopt. */
            blocksQuestions: z.boolean().default(false),
            /** Zoekers moeten een opdracht voltooien (verstopper bevestigt). */
            requiresCompletion: z.boolean().default(false),
        })
        .strict(),
]);
export type Effect = z.infer<typeof effectSchema>;

const CARD_TYPES = ["time-bonus", "powerup", "curse"] as const;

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
        /** Wat het kost om de kaart te spelen. */
        cost: z
            .object({ discard: count.default(0) })
            .strict()
            .optional(),
    })
    .strict()
    .superRefine((card, ctx) => {
        const kind = card.effect.kind;
        const expected =
            kind === "time-bonus"
                ? "time-bonus"
                : kind === "curse"
                  ? "curse"
                  : "powerup";
        if (card.type !== expected) {
            ctx.addIssue({
                code: "custom",
                path: ["type"],
                message: `effect "${kind}" hoort bij type "${expected}", niet "${card.type}"`,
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
    .object({ id: slugId, name: z.string().trim().min(1) })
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
                    message: `id "${expansion.id}" komt al voor`,
                });
            }
            expansionIds.add(expansion.id);
        });
        cards.forEach((card, i) => {
            if (card.expansion && !expansionIds.has(card.expansion)) {
                ctx.addIssue({
                    code: "custom",
                    path: ["cards", i, "expansion"],
                    message: `uitbreiding "${card.expansion}" staat niet in "expansions"`,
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
                    message: `id "${card.id}" komt al voor bij cards[${first}]`,
                });
            } else {
                seen.set(card.id, i);
            }
        });
    });

const categoryRulesSchema = z
    .object({
        /** Kaarten die de verstopper trekt na deze vraag. */
        draw: count,
        /** Waarvan hij er zoveel mag houden. */
        keep: count,
        /** Tijd om te antwoorden. */
        answerMinutes: positive,
    })
    .strict()
    .refine((r) => r.keep <= r.draw, {
        message: "keep mag niet groter zijn dan draw",
        path: ["keep"],
    });

export const GAME_SIZES = ["small", "medium", "large"] as const;
export type GameSize = (typeof GAME_SIZES)[number];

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
        /**
         * Verouderd en genegeerd: de straal hangt niet van de spelgrootte af
         * maar wordt bij het aanmaken van het spel gekozen. Blijft toegestaan
         * zodat een oudere rules.json niet ongeldig wordt.
         */
        hidingZone: hidingZoneSchema.optional(),
        handLimit: z.number().int().positive().optional(),
        uniqueQuestions: z.boolean().optional(),
        categories: z
            .record(z.enum(CATEGORIES), categoryRulesSchema)
            .optional(),
    })
    .strict();

export const rulesSchema = z
    .object({
        hidingMinutes: positive,
        /**
         * Standaardstraal van het verstopgebied; de spelleider kan hem per spel
         * aanpassen in de lobby. Leeg = de spelers stellen hem zelf in.
         */
        hidingZone: hidingZoneSchema.optional(),
        handLimit: z.number().int().positive(),
        /** Een vraag van dezelfde soort met dezelfde waarde mag maar één keer per ronde. */
        uniqueQuestions: z.boolean().default(false),
        categories: z.record(z.enum(CATEGORIES), categoryRulesSchema),
        /** Afwijkingen per spelgrootte; de spelleider kiest de grootte. */
        sizes: z.record(z.enum(GAME_SIZES), sizeRulesSchema).optional(),
    })
    .strict()
    .superRefine((rules, ctx) => {
        for (const category of APP_CATEGORIES) {
            if (!rules.categories[category]) {
                ctx.addIssue({
                    code: "custom",
                    path: ["categories", category],
                    message: "ontbreekt",
                });
            }
        }
    });
export type Rules = z.infer<typeof rulesSchema>;

/** Spelgroottes die in rules.json staan (leeg = geen keuze). */
export const sizesOf = (rules: Rules) =>
    GAME_SIZES.filter((size) => rules.sizes?.[size]);

/** De regels voor één spelgrootte: algemene regels met de afwijkingen erover. */
export const rulesForSize = (rules: Rules, size: GameSize | null): Rules => {
    const { sizes, ...base } = rules;
    const found = size ? sizes?.[size] : undefined;
    if (!found) return base;
    // De straal van het verstopgebied hangt niet van de spelgrootte af.
    const { hidingZone: _ignored, ...extra } = found;
    return {
        ...base,
        ...extra,
        categories: { ...base.categories, ...extra.categories },
    } as Rules;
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
    | { ok: false; errors: string[]; loadedAt: number };

const formatPath = (path: (string | number)[]) =>
    path
        .map((p, i) =>
            typeof p === "number" ? `[${p}]` : i === 0 ? p : `.${p}`,
        )
        .join("");

/** Zod-fouten als leesbare regels, bijv. `cards.json: cards[3].effect.minutes: ...` */
export const formatIssues = (file: string, error: z.ZodError) =>
    error.issues.map((issue) => {
        const where = formatPath(issue.path);
        return `${file}: ${where ? `${where}: ` : ""}${issue.message}`;
    });

const readJson = async (dir: string, file: string) => {
    let text: string;
    try {
        text = await readFile(join(dir, file), "utf8");
    } catch (e: any) {
        if (e?.code === "ENOENT") {
            return { error: `${file}: bestand ontbreekt in ${dir}` };
        }
        return { error: `${file}: kan niet gelezen worden (${e?.message})` };
    }
    try {
        return { data: JSON.parse(text) as unknown };
    } catch (e: any) {
        return { error: `${file}: geen geldige JSON (${e?.message})` };
    }
};

/** Controleert de tekst van één bestand (beheerpagina); lege lijst = goed. */
export const checkFileText = (
    file: typeof CARDS_FILE | typeof RULES_FILE,
    text: string,
): string[] => {
    let data: unknown;
    try {
        data = JSON.parse(text);
    } catch (e: any) {
        return [`${file}: geen geldige JSON (${e?.message})`];
    }
    const schema = file === CARDS_FILE ? cardsFileSchema : rulesSchema;
    const parsed = schema.safeParse(data);
    return parsed.success ? [] : formatIssues(file, parsed.error);
};

/** Leest en controleert cards.json en rules.json uit `dir`. */
export const loadContent = async (dir: string): Promise<Content> => {
    const errors: string[] = [];
    const loadedAt = Date.now();

    const cardsJson = await readJson(dir, CARDS_FILE);
    const rulesJson = await readJson(dir, RULES_FILE);

    let cards: Card[] | undefined;
    let expansions: Expansion[] = [];
    if ("error" in cardsJson) {
        errors.push(cardsJson.error!);
    } else {
        const parsed = cardsFileSchema.safeParse(cardsJson.data);
        if (parsed.success) {
            cards = parsed.data.cards;
            expansions = parsed.data.expansions;
        } else errors.push(...formatIssues(CARDS_FILE, parsed.error));
    }

    let rules: Rules | undefined;
    if ("error" in rulesJson) {
        errors.push(rulesJson.error!);
    } else {
        const parsed = rulesSchema.safeParse(rulesJson.data);
        if (parsed.success) rules = parsed.data;
        else errors.push(...formatIssues(RULES_FILE, parsed.error));
    }

    if (errors.length || !cards || !rules) {
        return { ok: false, errors, loadedAt };
    }
    return { ok: true, cards, expansions, rules, errors: [], loadedAt };
};

/** Samenvatting zonder kaartteksten, voor de app en de beheerpagina. */
export const summarizeContent = (content: Content) => {
    if (!content.ok) {
        return {
            ok: false,
            errors: content.errors,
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
        /** Standaardstraal voor nieuwe spellen (de lobby toont hem). */
        hidingZone: content.rules.hidingZone ?? null,
        sizes: sizesOf(content.rules).map((size) => ({
            size,
            hidingMinutes: rulesForSize(content.rules, size).hidingMinutes,
        })),
    };
};
