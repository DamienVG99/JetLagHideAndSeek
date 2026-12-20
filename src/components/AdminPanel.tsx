// Beheerpagina (/admin): kaarten en regels invoeren, spellen bekijken en
// opruimen. Alles gaat via de spelserver, met het beheerwachtwoord.
import { useEffect, useState } from "react";

import { QuestionMenuEditor } from "@/components/QuestionMenuEditor";
import { Button } from "@/components/ui/button";
import { RawInput } from "@/components/ui/input";
import { t } from "@/i18n";
import { adminRequest, PASSWORD_KEY } from "@/lib/admin-api";
import { openTutorialMenu } from "@/lib/tutorial";
import { cn } from "@/lib/utils";

const request = adminRequest;

// ---------- Kaarten ----------

const EFFECTS = {
    "time-bonus": t("Time bonus"),
    "time-bonus-percent": t("Time bonus (percentage)"),
    "time-bonus-random": t("Time bonus (random, dice)"),
    veto: t("Veto question"),
    randomize: t("Randomize question"),
    duplicate: t("Duplicate a card"),
    move: t("Move"),
    "time-trap": t("Time trap"),
    "discard-draw": t("Discard and draw"),
    "expand-hand": t("Bigger hand"),
    curse: t("Curse"),
};
type EffectKind = keyof typeof EFFECTS;

type CardForm = {
    id: string;
    title: string;
    text: string;
    count: number;
    effect: { kind: EffectKind; [key: string]: unknown };
    cost?: { discard: number };
    /** Alleen curses: wat het kost om te spelen. */
    castingCost?: { kind: string; [key: string]: unknown };
    /** Getallen per spelgrootte voor `{naam}` in de tekst. */
    variables?: Record<string, unknown>;
    /** Uitbreiding; leeg = basisspel. */
    expansion?: string;
};
type ExpansionForm = {
    id: string;
    name: string;
    /** Expert mode: de regels uit `expert` in rules.json gelden. */
    expert?: boolean;
    /** Basiskaarten die uit het deck gaan zolang de uitbreiding aan staat. */
    removeBase?: { type: string; minutes?: number }[];
};

const SIZE_LABELS = {
    small: t("Small game"),
    medium: t("Medium game"),
    large: t("Large game"),
};

type PerSize = { small?: number; medium?: number; large?: number };

/** Tijdbonus als waarde per grootte; een oud enkel getal geldt voor alle groottes. */
const bonusPerSize = (minutes: unknown): PerSize =>
    typeof minutes === "number"
        ? { small: minutes, medium: minutes, large: minutes }
        : ((minutes as PerSize | undefined) ?? {});

const typeOf = (kind: EffectKind) =>
    kind === "time-bonus" ||
    kind === "time-bonus-percent" ||
    kind === "time-bonus-random"
        ? "time-bonus"
        : kind === "curse"
          ? "curse"
          : "powerup";

const slug = (title: string) =>
    title
        .toLowerCase()
        .normalize("NFD")
        .replace(/[̀-ͯ]/g, "")
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "") || "card";

const uniqueId = (base: string, cards: CardForm[], self?: CardForm) => {
    let id = base;
    for (let n = 2; cards.some((c) => c !== self && c.id === id); n++) {
        id = `${base}-${n}`;
    }
    return id;
};

/** Eén getal uit een waarde die ook per spelgrootte kan zijn (dan: "medium"). */
const plainNumber = (value: unknown) =>
    typeof value === "number"
        ? value
        : typeof (value as any)?.medium === "number"
          ? ((value as any).medium as number)
          : (undefined as unknown as number);

/** Standaardvelden per effect, zodat een nieuwe kaart meteen klopt. */
const defaultEffect = (kind: EffectKind): CardForm["effect"] => {
    switch (kind) {
        case "time-bonus":
            return { kind, minutes: { small: 1, medium: 1, large: 1 } };
        case "time-bonus-percent":
            return { kind, percent: 10 };
        case "time-bonus-random":
            return {
                kind,
                minutesPerPip: { small: 1, medium: 1, large: 1 },
                dice: 1,
                sides: 6,
            };
        case "time-trap":
            return {
                kind,
                minutes: 5,
                growMinutes: 1,
                growEveryMinutes: 10,
            };
        case "discard-draw":
            return { kind, discard: 1, draw: 1 };
        case "expand-hand":
            return { kind, extra: 1, draw: 0 };
        case "curse":
            return { kind, blocksQuestions: false, requiresCompletion: false };
        default:
            return { kind };
    }
};

/** Zet de formulieren om naar cards.json. */
const cardsToJson = (cards: CardForm[], expansions: ExpansionForm[] = []) =>
    JSON.stringify(
        {
            ...(expansions.length ? { expansions } : {}),
            cards: cards.map((card) => ({
                id: card.id,
                type: typeOf(card.effect.kind),
                title: card.title,
                text: card.text,
                count: card.count,
                ...(card.expansion ? { expansion: card.expansion } : {}),
                effect: card.effect,
                ...(card.cost?.discard ? { cost: card.cost } : {}),
                ...(card.effect.kind === "curse" && card.castingCost
                    ? { castingCost: card.castingCost }
                    : {}),
                ...(card.variables && Object.keys(card.variables).length
                    ? { variables: card.variables }
                    : {}),
            })),
        },
        null,
        4,
    );

const NumberField = ({
    label,
    value,
    onChange,
    optional,
    min = 0,
    step = 1,
}: {
    label: string;
    value: number | undefined;
    onChange: (value: number | undefined) => void;
    optional?: boolean;
    min?: number;
    step?: number;
}) => (
    <label className="flex flex-col gap-1 text-sm">
        {label}
        <RawInput
            type="number"
            inputMode="decimal"
            min={min}
            step={step}
            value={value ?? ""}
            placeholder={optional ? "—" : undefined}
            onChange={(e) =>
                onChange(
                    e.target.value === "" ? undefined : Number(e.target.value),
                )
            }
        />
    </label>
);

/** Geavanceerd: een stuk JSON bewerken (voor velden die het formulier niet kent). */
const JsonField = ({
    label,
    help,
    value,
    onChange,
}: {
    label: string;
    help?: string;
    value: unknown;
    onChange: (value: any) => void;
}) => {
    const [text, setText] = useState(JSON.stringify(value ?? {}, null, 2));
    const [error, setError] = useState(false);
    return (
        <label className="flex flex-col gap-1 text-sm">
            {label}
            {help && (
                <span className="text-xs text-muted-foreground">{help}</span>
            )}
            <textarea
                className={cn(
                    "min-h-24 rounded-md border border-input bg-background p-2 font-mono text-xs",
                    error && "border-red-500",
                )}
                value={text}
                spellCheck={false}
                onChange={(e) => {
                    setText(e.target.value);
                    try {
                        onChange(JSON.parse(e.target.value || "{}"));
                        setError(false);
                    } catch {
                        setError(true);
                    }
                }}
            />
            {error && (
                <span className="text-xs text-red-500">
                    {t(
                        "This is not valid JSON yet; the last valid version is kept.",
                    )}
                </span>
            )}
        </label>
    );
};

const CheckField = ({
    label,
    checked,
    onChange,
}: {
    label: string;
    checked: boolean;
    onChange: (checked: boolean) => void;
}) => (
    <label className="flex items-center gap-2 text-sm">
        <input
            type="checkbox"
            className="h-4 w-4"
            checked={checked}
            onChange={(e) => onChange(e.target.checked)}
        />
        {label}
    </label>
);

/** Een getal per spelgrootte (een oud enkel getal geldt voor alle groottes). */
const SizeFields = ({
    label,
    value,
    onChange,
    step = 0.5,
}: {
    label: string;
    value: unknown;
    onChange: (value: PerSize) => void;
    step?: number;
}) => (
    <fieldset className="flex flex-col gap-1">
        <legend className="text-sm">{label}</legend>
        <div className="grid grid-cols-3 gap-2">
            {(["small", "medium", "large"] as const).map((size) => (
                <NumberField
                    key={size}
                    label={SIZE_LABELS[size]}
                    step={step}
                    value={bonusPerSize(value)[size]}
                    onChange={(n) =>
                        onChange({ ...bonusPerSize(value), [size]: n })
                    }
                />
            ))}
        </div>
    </fieldset>
);

const COST_KINDS = {
    "discard-cards": t("Discard cards"),
    "discard-hand": t("Discard your hand"),
    task: t("Task with proof"),
    dice: t("Roll a die (video)"),
    "seekers-condition": t("Condition for the seekers"),
};
const PROOFS = {
    photo: t("Photo"),
    video: t("Video"),
    "photo-or-video": t("Photo or video"),
    none: t("No proof, hiders confirm"),
};

/** Voorwaarde voor de zoekers: eigen tekst en eventueel een afstand. */
const SeekersConditionFields = ({
    cost,
    set,
    full,
}: {
    cost: NonNullable<CardForm["castingCost"]>;
    set: (changes: Record<string, unknown>) => void;
    full: (value: unknown) => PerSize | undefined;
}) => {
    const mode =
        cost.maxDistanceKm !== undefined
            ? "max"
            : cost.minDistanceKm !== undefined
              ? "min"
              : "";
    const distance = cost.maxDistanceKm ?? cost.minDistanceKm;
    return (
        <>
            <label className="flex flex-col gap-1 text-sm">
                {t("Condition in your own words")}
                <RawInput
                    value={(cost.text as string) ?? ""}
                    placeholder={t("e.g. within {distance} of a lake")}
                    onChange={(e) =>
                        set({
                            text: e.target.value.trim()
                                ? e.target.value
                                : undefined,
                        })
                    }
                />
            </label>
            <label className="flex flex-col gap-1 text-sm">
                {t("Distance")}
                <select
                    className="h-10 rounded-md border border-input bg-background px-2 text-sm"
                    value={mode}
                    onChange={(e) => {
                        const next = e.target.value;
                        const value = distance ?? 1;
                        set({
                            minDistanceKm: next === "min" ? value : undefined,
                            maxDistanceKm: next === "max" ? value : undefined,
                        });
                    }}
                >
                    <option value="">{t("No distance")}</option>
                    <option value="min">
                        {t("At least this far from the hiders")}
                    </option>
                    <option value="max">
                        {t("At most this far (within), see the condition")}
                    </option>
                </select>
            </label>
            {mode && (
                <SizeFields
                    label={t("Distance in km, per game size (0.3 = 300 m)")}
                    step={0.1}
                    value={distance}
                    onChange={(km) =>
                        set({
                            [mode === "max"
                                ? "maxDistanceKm"
                                : "minDistanceKm"]: full(km) ?? km,
                        })
                    }
                />
            )}
            <p className="text-xs text-muted-foreground">
                {t(
                    "Use {distance} in the condition; it becomes the distance for the game size.",
                )}
            </p>
        </>
    );
};

/** Casting cost van een curse. */
const CastingCostEditor = ({
    cost,
    onChange,
}: {
    cost: CardForm["castingCost"];
    onChange: (cost: CardForm["castingCost"]) => void;
}) => {
    const set = (changes: Record<string, unknown>) =>
        onChange({ ...cost!, ...changes });
    const full = (value: unknown) => {
        const v = bonusPerSize(value);
        return v.small && v.medium && v.large ? v : undefined;
    };
    return (
        <fieldset className="flex flex-col gap-2 rounded-md border p-2">
            <legend className="px-1 text-sm">{t("Casting cost")}</legend>
            <select
                className="h-10 rounded-md border border-input bg-background px-2 text-sm"
                value={cost?.kind ?? ""}
                onChange={(e) => {
                    const kind = e.target.value;
                    onChange(
                        !kind
                            ? undefined
                            : kind === "discard-cards"
                              ? { kind, count: 1 }
                              : kind === "task"
                                ? { kind, proof: "photo" }
                                : kind === "dice"
                                  ? { kind, sides: 6, noEffect: "even" }
                                  : { kind },
                    );
                }}
            >
                <option value="">{t("None")}</option>
                {Object.entries(COST_KINDS).map(([value, label]) => (
                    <option key={value} value={value}>
                        {label}
                    </option>
                ))}
            </select>
            {cost?.kind === "discard-cards" && (
                <>
                    <SizeFields
                        label={t("Number of cards, per game size")}
                        value={cost.count}
                        onChange={(count) =>
                            set({ count: full(count) ?? count })
                        }
                    />
                    <label className="flex flex-col gap-1 text-sm">
                        {t("Only cards of this type")}
                        <select
                            className="h-10 rounded-md border border-input bg-background px-2 text-sm"
                            value={(cost.cardType as string) ?? ""}
                            onChange={(e) =>
                                set({ cardType: e.target.value || undefined })
                            }
                        >
                            <option value="">{t("Any card")}</option>
                            <option value="time-bonus">
                                {t("Time bonus")}
                            </option>
                            <option value="powerup">{t("Powerup")}</option>
                            <option value="curse">{t("Curse")}</option>
                        </select>
                    </label>
                </>
            )}
            {cost?.kind === "task" && (
                <label className="flex flex-col gap-1 text-sm">
                    {t("Proof")}
                    <select
                        className="h-10 rounded-md border border-input bg-background px-2 text-sm"
                        value={(cost.proof as string) ?? "photo"}
                        onChange={(e) => set({ proof: e.target.value })}
                    >
                        {Object.entries(PROOFS).map(([value, label]) => (
                            <option key={value} value={value}>
                                {label}
                            </option>
                        ))}
                    </select>
                </label>
            )}
            {cost?.kind === "dice" && (
                <div className="grid grid-cols-2 gap-2">
                    <NumberField
                        label={t("Sides of the die")}
                        min={2}
                        value={cost.sides as number}
                        onChange={(sides) => set({ sides })}
                    />
                    <label className="flex flex-col gap-1 text-sm">
                        {t("No effect on")}
                        <select
                            className="h-10 rounded-md border border-input bg-background px-2 text-sm"
                            value={(cost.noEffect as string) ?? "even"}
                            onChange={(e) => set({ noEffect: e.target.value })}
                        >
                            <option value="even">{t("An even number")}</option>
                            <option value="odd">{t("An odd number")}</option>
                        </select>
                    </label>
                </div>
            )}
            {cost?.kind === "seekers-condition" && (
                <SeekersConditionFields cost={cost} set={set} full={full} />
            )}
            {cost?.kind === "task" || cost?.kind === "seekers-condition" ? (
                <p className="text-xs text-muted-foreground">
                    {t(
                        "The server cannot check this: the hiders confirm it or send proof.",
                    )}
                </p>
            ) : null}
        </fieldset>
    );
};

/** Getallen per spelgrootte voor in de tekst van de kaart: {naam}. */
const VariablesEditor = ({
    variables,
    onChange,
}: {
    variables: Record<string, unknown> | undefined;
    onChange: (variables: Record<string, unknown> | undefined) => void;
}) => {
    const entries = Object.entries(variables ?? {});
    const update = (next: [string, unknown][]) =>
        onChange(next.length ? Object.fromEntries(next) : undefined);
    return (
        <fieldset className="flex flex-col gap-2 rounded-md border p-2">
            <legend className="px-1 text-sm">
                {t("Numbers per game size for the text")}
            </legend>
            <p className="text-xs text-muted-foreground">
                {t(
                    "Use {name} in the text; it becomes the number for the game size.",
                )}
            </p>
            {entries.map(([name, value], i) => (
                <div key={i} className="flex flex-col gap-1">
                    <div className="flex gap-2">
                        <RawInput
                            value={name}
                            onChange={(e) =>
                                update(
                                    entries.map((entry, j) =>
                                        j === i
                                            ? [
                                                  e.target.value.replace(
                                                      /[^a-zA-Z0-9_]/g,
                                                      "",
                                                  ),
                                                  value,
                                              ]
                                            : entry,
                                    ),
                                )
                            }
                        />
                        <Button
                            variant="outline"
                            size="sm"
                            onClick={() =>
                                update(entries.filter((_, j) => j !== i))
                            }
                        >
                            {t("Remove")}
                        </Button>
                    </div>
                    <SizeFields
                        label={`{${name}}`}
                        value={value}
                        onChange={(next) =>
                            update(
                                entries.map((entry, j) =>
                                    j === i ? [name, next] : entry,
                                ),
                            )
                        }
                    />
                </div>
            ))}
            <Button
                variant="outline"
                size="sm"
                onClick={() =>
                    update([
                        ...entries,
                        [
                            `x${entries.length + 1}`,
                            { small: 1, medium: 1, large: 1 },
                        ],
                    ])
                }
            >
                {t("Add a number")}
            </Button>
        </fieldset>
    );
};

const CardEditor = ({
    card,
    cards,
    expansions,
    onChange,
}: {
    card: CardForm;
    cards: CardForm[];
    expansions: ExpansionForm[];
    onChange: (card: CardForm) => void;
}) => {
    const set = (changes: Partial<CardForm>) =>
        onChange({ ...card, ...changes });
    const setEffect = (changes: Record<string, unknown>) =>
        set({ effect: { ...card.effect, ...changes } });
    const kind = card.effect.kind;
    return (
        <div className="flex flex-col gap-2 pt-2">
            <label className="flex flex-col gap-1 text-sm">
                {t("Title")}
                <RawInput
                    value={card.title}
                    onChange={(e) => {
                        const title = e.target.value;
                        // Het id volgt de titel, tenzij het zelf aangepast is.
                        const auto = uniqueId(slug(card.title), cards, card);
                        set({
                            title,
                            ...(card.id === auto
                                ? { id: uniqueId(slug(title), cards, card) }
                                : {}),
                        });
                    }}
                />
            </label>
            <label className="flex flex-col gap-1 text-sm">
                {t("Text")}
                <textarea
                    className="min-h-20 rounded-md border border-input bg-background px-3 py-2 text-sm"
                    value={card.text}
                    onChange={(e) => set({ text: e.target.value })}
                />
            </label>
            <div className="grid grid-cols-2 gap-2">
                <NumberField
                    label={t("Copies in deck")}
                    min={1}
                    value={card.count}
                    onChange={(count) => set({ count: count ?? 1 })}
                />
                <label className="flex flex-col gap-1 text-sm">
                    {t("What it does")}
                    <select
                        className="h-10 rounded-md border border-input bg-background px-2 text-sm"
                        value={kind}
                        onChange={(e) =>
                            set({
                                effect: defaultEffect(
                                    e.target.value as EffectKind,
                                ),
                            })
                        }
                    >
                        {Object.entries(EFFECTS).map(([value, label]) => (
                            <option key={value} value={value}>
                                {label}
                            </option>
                        ))}
                    </select>
                </label>
            </div>
            {kind === "time-bonus" && (
                <fieldset className="flex flex-col gap-1">
                    <legend className="text-sm">
                        {t("Minutes added to the score, per game size")}
                    </legend>
                    <div className="grid grid-cols-3 gap-2">
                        {(["small", "medium", "large"] as const).map((size) => (
                            <NumberField
                                key={size}
                                label={SIZE_LABELS[size]}
                                step={0.5}
                                value={bonusPerSize(card.effect.minutes)[size]}
                                onChange={(value) =>
                                    setEffect({
                                        minutes: {
                                            ...bonusPerSize(
                                                card.effect.minutes,
                                            ),
                                            [size]: value,
                                        },
                                    })
                                }
                            />
                        ))}
                    </div>
                </fieldset>
            )}
            {kind === "time-bonus-random" && (
                <fieldset className="flex flex-col gap-1">
                    <legend className="text-sm">
                        {t(
                            "Minutes per rolled pip, per game size (dice are rolled when the round ends)",
                        )}
                    </legend>
                    <div className="grid grid-cols-3 gap-2">
                        {(["small", "medium", "large"] as const).map((size) => (
                            <NumberField
                                key={size}
                                label={SIZE_LABELS[size]}
                                step={0.5}
                                value={
                                    bonusPerSize(card.effect.minutesPerPip)[
                                        size
                                    ]
                                }
                                onChange={(value) =>
                                    setEffect({
                                        minutesPerPip: {
                                            ...bonusPerSize(
                                                card.effect.minutesPerPip,
                                            ),
                                            [size]: value,
                                        },
                                    })
                                }
                            />
                        ))}
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                        <NumberField
                            label={t("Number of dice")}
                            value={Number(card.effect.dice ?? 1)}
                            onChange={(dice) => setEffect({ dice })}
                        />
                        <NumberField
                            label={t("Sides per die")}
                            value={Number(card.effect.sides ?? 6)}
                            onChange={(sides) => setEffect({ sides })}
                        />
                    </div>
                </fieldset>
            )}
            {kind === "time-bonus-percent" && (
                <NumberField
                    label={t("Percent of the total hiding time")}
                    step={0.5}
                    value={plainNumber(card.effect.percent)}
                    onChange={(percent) => setEffect({ percent })}
                />
            )}
            {kind === "time-trap" && (
                <div className="grid grid-cols-2 gap-2">
                    <NumberField
                        label={t("Minutes when placed")}
                        step={0.5}
                        value={plainNumber(card.effect.minutes)}
                        onChange={(minutes) => setEffect({ minutes })}
                    />
                    <NumberField
                        label={t("Extra minutes per step")}
                        optional
                        step={0.5}
                        value={plainNumber(card.effect.growMinutes)}
                        onChange={(growMinutes) => setEffect({ growMinutes })}
                    />
                    <NumberField
                        label={t("Step length in minutes")}
                        optional
                        step={0.5}
                        value={plainNumber(card.effect.growEveryMinutes)}
                        onChange={(growEveryMinutes) =>
                            setEffect({ growEveryMinutes })
                        }
                    />
                    <NumberField
                        label={t("Maximum minutes (empty: none)")}
                        optional
                        step={0.5}
                        value={plainNumber(card.effect.maxMinutes)}
                        onChange={(maxMinutes) => setEffect({ maxMinutes })}
                    />
                </div>
            )}
            {kind === "discard-draw" && (
                <div className="grid grid-cols-2 gap-2">
                    <NumberField
                        label={t("Discard")}
                        value={card.effect.discard as number}
                        onChange={(discard) => setEffect({ discard })}
                    />
                    <NumberField
                        label={t("Draw")}
                        value={card.effect.draw as number}
                        onChange={(draw) => setEffect({ draw })}
                    />
                </div>
            )}
            {kind === "expand-hand" && (
                <div className="grid grid-cols-2 gap-2">
                    <NumberField
                        label={t("Extra cards in hand")}
                        min={1}
                        value={card.effect.extra as number}
                        onChange={(extra) => setEffect({ extra })}
                    />
                    <NumberField
                        label={t("Draw")}
                        value={(card.effect.draw as number) ?? 0}
                        onChange={(draw) => setEffect({ draw })}
                    />
                </div>
            )}
            {kind === "curse" && (
                <>
                    <NumberField
                        label={t("Duration in minutes (empty: until done)")}
                        optional
                        step={0.5}
                        value={
                            typeof card.effect.durationMinutes === "number"
                                ? card.effect.durationMinutes
                                : (undefined as unknown as number)
                        }
                        onChange={(durationMinutes) =>
                            setEffect({ durationMinutes })
                        }
                    />
                    <CheckField
                        label={t("Seekers cannot ask questions while it runs")}
                        checked={!!card.effect.blocksQuestions}
                        onChange={(blocksQuestions) =>
                            setEffect({ blocksQuestions })
                        }
                    />
                    <CheckField
                        label={t(
                            "Seekers must complete a task (hiders confirm)",
                        )}
                        checked={!!card.effect.requiresCompletion}
                        onChange={(requiresCompletion) =>
                            setEffect({
                                requiresCompletion,
                                ...(requiresCompletion
                                    ? {}
                                    : { completionProof: undefined }),
                            })
                        }
                    />
                    {card.effect.requiresCompletion && (
                        <label className="flex flex-col gap-1 text-sm">
                            {t("Proof the seekers must send")}
                            <select
                                className="h-10 rounded-md border border-input bg-background px-2 text-sm"
                                value={
                                    (card.effect.completionProof as string) ??
                                    "none"
                                }
                                onChange={(e) =>
                                    setEffect({
                                        completionProof:
                                            e.target.value === "none"
                                                ? undefined
                                                : e.target.value,
                                    })
                                }
                            >
                                <option value="none">
                                    {t("No proof, seekers just confirm")}
                                </option>
                                {Object.entries(PROOFS)
                                    .filter(([value]) => value !== "none")
                                    .map(([value, label]) => (
                                        <option key={value} value={value}>
                                            {label}
                                        </option>
                                    ))}
                            </select>
                        </label>
                    )}
                </>
            )}
            {kind !== "time-bonus" &&
                kind !== "time-bonus-percent" &&
                kind !== "time-bonus-random" && (
                    <NumberField
                        label={t("Cost: cards to discard first")}
                        value={card.cost?.discard ?? 0}
                        onChange={(discard) =>
                            set({ cost: discard ? { discard } : undefined })
                        }
                    />
                )}
            {kind === "curse" && (
                <CastingCostEditor
                    cost={card.castingCost}
                    onChange={(castingCost) => set({ castingCost })}
                />
            )}
            {kind === "curse" && (
                <details className="rounded-md border border-input p-2">
                    <summary className="cursor-pointer text-sm font-semibold">
                        {t("Expert mode and advanced fields (JSON)")}
                    </summary>
                    <div className="flex flex-col gap-2 pt-2">
                        <JsonField
                            label={t("Effect")}
                            help={t(
                                "Also holds the Expert fields: banAfterNo, resolution, secretQuestion, onlyCategories, repeatReward, rewardMods, handBonus, deckOnly, searchDeck, perStation.",
                            )}
                            value={card.effect}
                            onChange={(effect) =>
                                set({
                                    effect: { ...effect, kind: "curse" },
                                })
                            }
                        />
                        <JsonField
                            label={t("Casting cost")}
                            help={t(
                                "Also the Expert kinds: discard-bonus-minutes, discard-random, reduce-hand, questions-answered, and discard-hand with except. Empty object = none.",
                            )}
                            value={card.castingCost ?? {}}
                            onChange={(castingCost) =>
                                set({
                                    castingCost: castingCost?.kind
                                        ? castingCost
                                        : undefined,
                                })
                            }
                        />
                    </div>
                </details>
            )}
            <VariablesEditor
                variables={card.variables}
                onChange={(variables) => set({ variables })}
            />
            {expansions.length > 0 && (
                <label className="flex flex-col gap-1 text-sm">
                    {t("Belongs to")}
                    <select
                        className="h-10 rounded-md border border-input bg-background px-2 text-sm"
                        value={card.expansion ?? ""}
                        onChange={(e) =>
                            set({ expansion: e.target.value || undefined })
                        }
                    >
                        <option value="">{t("Base game")}</option>
                        {expansions.map((expansion) => (
                            <option key={expansion.id} value={expansion.id}>
                                {expansion.name}
                            </option>
                        ))}
                    </select>
                </label>
            )}
            <label className="flex flex-col gap-1 text-sm">
                {t("Id (used inside the app)")}
                <RawInput
                    value={card.id}
                    onChange={(e) =>
                        set({
                            id: uniqueId(slug(e.target.value), cards, card),
                        })
                    }
                />
            </label>
        </div>
    );
};

const effectSummary = (card: CardForm) => {
    const e = card.effect;
    switch (e.kind) {
        case "time-bonus": {
            const m = bonusPerSize(e.minutes);
            return m.small === m.medium && m.medium === m.large
                ? `+${m.small} min`
                : `+${m.small} / ${m.medium} / ${m.large} min`;
        }
        case "time-bonus-percent":
            return `+${plainNumber(e.percent)}%`;
        case "time-bonus-random":
            return `${Number(e.dice ?? 1)}d${Number(e.sides ?? 6)} × ${plainNumber(e.minutesPerPip)} min`;
        case "time-trap":
            return e.growMinutes
                ? t("+{min} min, +{grow} per {every} min", {
                      min: String(plainNumber(e.minutes)),
                      grow: String(plainNumber(e.growMinutes)),
                      every: String(plainNumber(e.growEveryMinutes)),
                  })
                : `+${plainNumber(e.minutes)} min`;
        case "discard-draw":
            return t("discard {discard}, draw {draw}", {
                discard: String(e.discard),
                draw: String(e.draw),
            });
        case "expand-hand":
            return e.draw
                ? t("+{n} hand, draw {draw}", {
                      n: String(e.extra),
                      draw: String(e.draw),
                  })
                : t("+{n} hand", { n: String(e.extra) });
        case "curse":
            return [
                typeof e.durationMinutes === "number"
                    ? `${e.durationMinutes} min`
                    : e.durationMinutes
                      ? t("duration per size")
                      : e.durationVariable
                        ? `{${e.durationVariable}} ${e.durationUnit === "hours" ? t("hours") : "min"}`
                        : e.untilEndOfRound
                          ? t("rest of the round")
                          : null,
                e.blocksQuestions ? t("blocks questions") : null,
                e.requiresCompletion ? t("task") : null,
            ]
                .filter(Boolean)
                .join(", ");
        default:
            return "";
    }
};

// ---------- Regels ----------

const CATEGORIES = [
    "matching",
    "measuring",
    "radius",
    "thermometer",
    "tentacles",
] as const;
const SIZES = ["small", "medium", "large"] as const;
/** Optionele categorie: alleen nodig als je foto-vragen speelt. */
const OPTIONAL_CATEGORIES = ["photo"] as const;

const emptyRules = () => ({
    hidingMinutes: undefined,
    handLimit: undefined,
    uniqueQuestions: false,
    lateAnswer: { pauseHiderTime: true, noCards: true },
    categories: Object.fromEntries(
        CATEGORIES.map((c) => [
            c,
            { draw: undefined, keep: undefined, answerMinutes: undefined },
        ]),
    ),
});

/** Stralen waaruit een willekeurige radiusvraag gekozen wordt (kommagescheiden, in km). */
const RadiiField = ({
    value,
    onChange,
}: {
    value: { radius: number; unit: string }[];
    onChange: (value: { radius: number; unit: string }[]) => void;
}) => (
    <label className="flex flex-col gap-1 text-sm">
        {t("Radii for a random radius question")}
        <input
            className="h-10 rounded-md border border-input bg-background px-2"
            defaultValue={value.map((r) => r.radius).join(", ")}
            placeholder="1, 2, 5"
            onBlur={(e) =>
                onChange(
                    e.target.value
                        .split(",")
                        .map((x) => Number(x.trim()))
                        .filter((n) => n > 0)
                        .map((radius) => ({ radius, unit: "kilometers" })),
                )
            }
        />
    </label>
);

/** Straal van het verstopgebied (leeg = niet instellen). */
const ZoneRadiusField = ({
    value,
    onChange,
}: {
    value: { radius: number; unit: string } | undefined;
    onChange: (value: { radius: number; unit: string } | undefined) => void;
}) => (
    <div className="grid grid-cols-2 gap-2">
        <NumberField
            label={t("Hiding zone radius")}
            optional
            step={0.05}
            value={value?.radius}
            onChange={(radius) =>
                onChange(
                    radius === undefined
                        ? undefined
                        : { radius, unit: value?.unit ?? "kilometers" },
                )
            }
        />
        <label className="flex flex-col gap-1 text-sm">
            {t("Unit")}
            <select
                className="h-10 rounded-md border border-input bg-background px-2 text-sm"
                value={value?.unit ?? "kilometers"}
                disabled={!value}
                onChange={(e) =>
                    value && onChange({ ...value, unit: e.target.value })
                }
            >
                <option value="kilometers">{t("Kilometers")}</option>
                <option value="meters">{t("Meters")}</option>
                <option value="miles">{t("Miles")}</option>
            </select>
        </label>
    </div>
);

const EXPERT_CATEGORIES = [
    "matching",
    "measuring",
    "radius",
    "thermometer",
    "tentacles",
    "photo",
    "weather",
] as const;
const CATEGORY_NAMES: Record<string, string> = {
    matching: t("Matching"),
    measuring: t("Measuring"),
    radius: t("Radius"),
    thermometer: t("Thermometer"),
    tentacles: t("Tentacles"),
    photo: t("Photo"),
    weather: t("Weather"),
};
const STARTING_EFFECTS = [
    "veto",
    "randomize",
    "duplicate",
    "move",
    "discard-draw",
    "expand-hand",
] as const;

/** Regels voor Expert mode (de uitbreiding met "Expert mode" aangevinkt bij de kaarten). */
const ExpertRulesEditor = ({
    expert,
    onChange,
}: {
    expert: any;
    onChange: (expert: any) => void;
}) => {
    const e = expert ?? {};
    const set = (changes: Record<string, unknown>) => {
        const next = { ...e, ...changes };
        for (const key of Object.keys(next)) {
            if (next[key] === undefined) delete next[key];
        }
        onChange(Object.keys(next).length ? next : undefined);
    };
    const setCategory = (
        category: string,
        changes: Record<string, unknown>,
    ) => {
        const categories = {
            ...e.categories,
            [category]: { ...e.categories?.[category], ...changes },
        };
        const row = categories[category];
        for (const key of Object.keys(row)) {
            if (row[key] === undefined) delete row[key];
        }
        if (!Object.keys(row).length) delete categories[category];
        set({
            categories: Object.keys(categories).length ? categories : undefined,
        });
    };
    const toggle = (list: string[] | undefined, value: string) =>
        (list ?? []).includes(value)
            ? (list ?? []).filter((v) => v !== value)
            : [...(list ?? []), value];
    return (
        <details className="flex flex-col gap-2 rounded-md border border-input p-2">
            <summary className="cursor-pointer font-semibold">
                {t("Expert mode")}
            </summary>
            <div className="flex flex-col gap-3 pt-2">
                <p className="text-xs text-muted-foreground">
                    {t(
                        "Only applies when an expansion with “Expert mode” ticked (on the Cards tab) is on in the lobby. Only fill in what differs from the general rules.",
                    )}
                </p>
                <NumberField
                    label={t("Hand limit in Expert mode")}
                    optional
                    value={e.handLimit}
                    onChange={(handLimit) => set({ handLimit })}
                />
                <label className="flex items-center gap-2 text-sm">
                    <input
                        type="checkbox"
                        checked={e.noRepeat ?? true}
                        onChange={(ev) =>
                            set({
                                noRepeat: ev.target.checked ? undefined : false,
                            })
                        }
                    />
                    {t("Questions cannot be asked again until all are used")}
                </label>
                <fieldset className="flex flex-col gap-1 text-sm">
                    <legend>
                        {t("Categories that do not exist in Expert mode")}
                    </legend>
                    <div className="flex flex-wrap gap-3">
                        {EXPERT_CATEGORIES.map((c) => (
                            <label key={c} className="flex items-center gap-1">
                                <input
                                    type="checkbox"
                                    checked={(
                                        e.removeCategories ?? []
                                    ).includes(c)}
                                    onChange={() => {
                                        const next = toggle(
                                            e.removeCategories,
                                            c,
                                        );
                                        set({
                                            removeCategories: next.length
                                                ? next
                                                : undefined,
                                        });
                                    }}
                                />
                                {CATEGORY_NAMES[c]}
                            </label>
                        ))}
                    </div>
                </fieldset>
                <fieldset className="flex flex-col gap-1 text-sm">
                    <legend>
                        {t(
                            "The hiders start every round with a card with this effect",
                        )}
                    </legend>
                    <div className="flex flex-wrap gap-3">
                        {STARTING_EFFECTS.map((c) => (
                            <label key={c} className="flex items-center gap-1">
                                <input
                                    type="checkbox"
                                    checked={(e.startingEffects ?? []).includes(
                                        c,
                                    )}
                                    onChange={() => {
                                        const next = toggle(
                                            e.startingEffects,
                                            c,
                                        );
                                        set({
                                            startingEffects: next.length
                                                ? next
                                                : undefined,
                                        });
                                    }}
                                />
                                {EFFECTS[c as EffectKind] ?? c}
                            </label>
                        ))}
                    </div>
                </fieldset>
                <fieldset className="flex flex-col gap-1 text-sm">
                    <legend>{t("Endgame")}</legend>
                    <label className="flex items-center gap-2">
                        <input
                            type="checkbox"
                            checked={!!e.endgame?.cannotAnswer}
                            onChange={(ev) =>
                                set({
                                    endgame: cleanObject({
                                        ...e.endgame,
                                        cannotAnswer:
                                            ev.target.checked || undefined,
                                    }),
                                })
                            }
                        />
                        {t("“Cannot answer” is valid and still gives cards")}
                    </label>
                    <NumberField
                        label={t(
                            "The endgame only ends after the seekers were outside for this many minutes (empty = right away)",
                        )}
                        optional
                        value={e.endgame?.leaveAfterMinutes}
                        onChange={(leaveAfterMinutes) =>
                            set({
                                endgame: cleanObject({
                                    ...e.endgame,
                                    leaveAfterMinutes,
                                }),
                            })
                        }
                    />
                </fieldset>
                <div className="flex flex-col gap-2">
                    <h4 className="text-sm font-semibold">
                        {t("Question categories in Expert mode")}
                    </h4>
                    <p className="text-xs text-muted-foreground">
                        {t(
                            "Empty fields use the general rules. Weather needs all three of draw, keep and answer time. “No” draw/keep is what the hiders get when the answer is no.",
                        )}
                    </p>
                    {EXPERT_CATEGORIES.filter(
                        (c) => !(e.removeCategories ?? []).includes(c),
                    ).map((category) => {
                        const c = e.categories?.[category] ?? {};
                        return (
                            <div key={category} className="flex flex-col gap-1">
                                <span className="text-sm font-semibold">
                                    {CATEGORY_NAMES[category]}
                                </span>
                                <div className="grid grid-cols-3 gap-2">
                                    <NumberField
                                        label={t("Draw")}
                                        optional
                                        value={c.draw}
                                        onChange={(draw) =>
                                            setCategory(category, { draw })
                                        }
                                    />
                                    <NumberField
                                        label={t("Keep")}
                                        optional
                                        value={c.keep}
                                        onChange={(keep) =>
                                            setCategory(category, { keep })
                                        }
                                    />
                                    <NumberField
                                        label={t("Answer time (min)")}
                                        optional
                                        value={c.answerMinutes}
                                        onChange={(answerMinutes) =>
                                            setCategory(category, {
                                                answerMinutes,
                                            })
                                        }
                                    />
                                    <NumberField
                                        label={t("Draw on “no”")}
                                        optional
                                        value={c.noDraw}
                                        onChange={(noDraw) =>
                                            setCategory(category, { noDraw })
                                        }
                                    />
                                    <NumberField
                                        label={t("Keep on “no”")}
                                        optional
                                        value={c.noKeep}
                                        onChange={(noKeep) =>
                                            setCategory(category, { noKeep })
                                        }
                                    />
                                </div>
                            </div>
                        );
                    })}
                </div>
                <JsonField
                    label={t(
                        "Question menu in Expert mode (replaces the general menu)",
                    )}
                    help={t(
                        "Same format as the question menu above, plus weather: [{ metric, sizes }]. Empty object = use the general menu.",
                    )}
                    value={e.questionMenu ?? {}}
                    onChange={(questionMenu) =>
                        set({
                            questionMenu: Object.keys(questionMenu ?? {}).length
                                ? questionMenu
                                : undefined,
                        })
                    }
                />
                <JsonField
                    label={t("Differences per game size in Expert mode")}
                    help={t(
                        "Same format as the game sizes below (hidingMinutes, handLimit, categories). Empty object = none.",
                    )}
                    value={e.sizes ?? {}}
                    onChange={(sizes) =>
                        set({
                            sizes: Object.keys(sizes ?? {}).length
                                ? sizes
                                : undefined,
                        })
                    }
                />
            </div>
        </details>
    );
};

/** Verwijdert lege velden; geeft undefined als er niets overblijft. */
const cleanObject = (o: Record<string, unknown>) => {
    const entries = Object.entries(o).filter(([, v]) => v !== undefined);
    return entries.length ? Object.fromEntries(entries) : undefined;
};

const RulesEditor = ({
    rules,
    onChange,
}: {
    rules: any;
    onChange: (rules: any) => void;
}) => {
    const set = (changes: Record<string, unknown>) =>
        onChange({ ...rules, ...changes });
    const setCategory = (
        category: string,
        changes: Record<string, unknown>,
    ) => {
        const categories = {
            ...rules.categories,
            [category]: { ...rules.categories?.[category], ...changes },
        };
        // Een optionele categorie zonder getallen valt weg.
        if (
            (OPTIONAL_CATEGORIES as readonly string[]).includes(category) &&
            Object.values(categories[category]).every((v) => v === undefined)
        ) {
            delete categories[category];
        }
        set({ categories });
    };
    /** Afwijkende antwoordtijd van een categorie bij één spelgrootte. */
    const setSizeAnswer = (
        size: string,
        category: string,
        answerMinutes: number | undefined,
    ) => {
        const categories = { ...(rules.sizes?.[size]?.categories ?? {}) };
        const next = { ...categories[category], answerMinutes };
        if (answerMinutes === undefined) delete next.answerMinutes;
        if (Object.keys(next).length) categories[category] = next;
        else delete categories[category];
        setSize(size, {
            categories: Object.keys(categories).length ? categories : undefined,
        });
    };
    const setSize = (size: string, changes: Record<string, unknown> | null) => {
        const sizes = { ...(rules.sizes ?? {}) };
        if (changes === null) delete sizes[size];
        else {
            const next = { ...sizes[size], ...changes };
            // Leeg veld = de algemene waarde: niet als `undefined` opslaan.
            for (const key of Object.keys(next)) {
                if (next[key] === undefined) delete next[key];
            }
            sizes[size] = next;
        }
        set({ sizes: Object.keys(sizes).length ? sizes : undefined });
    };
    return (
        <div className="flex flex-col gap-4">
            <div className="grid grid-cols-2 gap-2">
                <NumberField
                    label={t("Hiding time (minutes)")}
                    step={0.5}
                    value={rules.hidingMinutes}
                    onChange={(hidingMinutes) => set({ hidingMinutes })}
                />
                <NumberField
                    label={t("Hand limit")}
                    min={1}
                    value={rules.handLimit}
                    onChange={(handLimit) => set({ handLimit })}
                />
            </div>
            <ZoneRadiusField
                value={rules.hidingZone}
                onChange={(hidingZone) => set({ hidingZone })}
            />
            <p className="text-xs text-muted-foreground">
                {t(
                    "Default for new games; each game size can have its own radius below. The game leader can still change it in the lobby.",
                )}
            </p>
            <CheckField
                label={t(
                    "Late answer: the hiding time is paused until the question is answered",
                )}
                checked={rules.lateAnswer?.pauseHiderTime ?? true}
                onChange={(pauseHiderTime) =>
                    set({
                        lateAnswer: {
                            noCards: true,
                            ...rules.lateAnswer,
                            pauseHiderTime,
                        },
                    })
                }
            />
            <CheckField
                label={t("Late answer: the hiders get no cards for it")}
                checked={rules.lateAnswer?.noCards ?? true}
                onChange={(noCards) =>
                    set({
                        lateAnswer: {
                            pauseHiderTime: true,
                            ...rules.lateAnswer,
                            noCards,
                        },
                    })
                }
            />

            <SizeFields
                label={t("Move time (minutes)")}
                value={rules.move?.minutes}
                onChange={(minutes) => {
                    const v = minutes as Record<string, number | undefined>;
                    set({
                        move:
                            v.small || v.medium || v.large
                                ? { minutes: v }
                                : undefined,
                    });
                }}
            />
            <RadiiField
                value={rules.randomize?.radii ?? []}
                onChange={(radii) =>
                    set({ randomize: radii.length ? { radii } : undefined })
                }
            />

            <div className="flex flex-col gap-2">
                <h3 className="font-semibold">{t("Per question category")}</h3>
                {[...CATEGORIES, ...OPTIONAL_CATEGORIES].map((category) => {
                    const c = rules.categories?.[category] ?? {};
                    return (
                        <div key={category} className="rounded-md border p-2">
                            <div className="pb-1 text-sm font-semibold capitalize">
                                {category}
                            </div>
                            {category === "photo" && (
                                <p className="pb-1 text-xs text-muted-foreground">
                                    {t(
                                        "Optional: fill these in to play photo questions. Leave empty to turn photo questions off.",
                                    )}
                                </p>
                            )}
                            <div className="grid grid-cols-3 gap-2">
                                <NumberField
                                    label={t("Draw")}
                                    value={c.draw}
                                    onChange={(draw) =>
                                        setCategory(category, { draw })
                                    }
                                />
                                <NumberField
                                    label={t("Keep")}
                                    value={c.keep}
                                    onChange={(keep) =>
                                        setCategory(category, { keep })
                                    }
                                />
                                <NumberField
                                    label={t("Answer min")}
                                    step={0.5}
                                    value={c.answerMinutes}
                                    onChange={(answerMinutes) =>
                                        setCategory(category, {
                                            answerMinutes,
                                        })
                                    }
                                />
                            </div>
                        </div>
                    );
                })}
            </div>

            <QuestionMenuEditor
                value={rules.questionMenu}
                onChange={(questionMenu) => set({ questionMenu })}
            />

            <ExpertRulesEditor
                expert={rules.expert}
                onChange={(expert) => set({ expert })}
            />

            <div className="flex flex-col gap-2">
                <h3 className="font-semibold">{t("Game sizes")}</h3>
                <p className="text-xs text-muted-foreground">
                    {t(
                        "Turn sizes on to let the game leader pick one in the lobby. Empty fields use the general rules above.",
                    )}
                </p>
                {SIZES.map((size) => {
                    const s = rules.sizes?.[size];
                    return (
                        <div key={size} className="rounded-md border p-2">
                            <CheckField
                                label={size[0].toUpperCase() + size.slice(1)}
                                checked={!!s}
                                onChange={(on) =>
                                    setSize(
                                        size,
                                        on
                                            ? {
                                                  hidingMinutes:
                                                      rules.hidingMinutes,
                                              }
                                            : null,
                                    )
                                }
                            />
                            {s && (
                                <div className="grid grid-cols-2 gap-2 pt-2">
                                    <NumberField
                                        label={t("Hiding time (minutes)")}
                                        optional
                                        step={0.5}
                                        value={s.hidingMinutes}
                                        onChange={(hidingMinutes) =>
                                            setSize(size, { hidingMinutes })
                                        }
                                    />
                                    <NumberField
                                        label={t("Hand limit")}
                                        optional
                                        min={1}
                                        value={s.handLimit}
                                        onChange={(handLimit) =>
                                            setSize(size, { handLimit })
                                        }
                                    />
                                    <div className="col-span-2">
                                        <ZoneRadiusField
                                            value={s.hidingZone}
                                            onChange={(hidingZone) =>
                                                setSize(size, { hidingZone })
                                            }
                                        />
                                    </div>
                                </div>
                            )}
                            {s && (
                                <fieldset className="flex flex-col gap-1 pt-2">
                                    <legend className="text-sm">
                                        {t(
                                            "Answer time for this size (minutes)",
                                        )}
                                    </legend>
                                    <div className="grid grid-cols-3 gap-2">
                                        {[...CATEGORIES, ...OPTIONAL_CATEGORIES]
                                            .filter(
                                                (category) =>
                                                    rules.categories?.[
                                                        category
                                                    ],
                                            )
                                            .map((category) => (
                                                <NumberField
                                                    key={category}
                                                    label={category}
                                                    optional
                                                    step={0.5}
                                                    value={
                                                        s.categories?.[category]
                                                            ?.answerMinutes
                                                    }
                                                    onChange={(n) =>
                                                        setSizeAnswer(
                                                            size,
                                                            category,
                                                            n,
                                                        )
                                                    }
                                                />
                                            ))}
                                    </div>
                                </fieldset>
                            )}
                        </div>
                    );
                })}
            </div>
        </div>
    );
};

// ---------- Bestanden laden/opslaan (gedeeld) ----------

type FileName = "cards.json" | "rules.json";

const useFile = (password: string, name: FileName) => {
    const [text, setText] = useState<string | null>(null);
    const [missing, setMissing] = useState(false);
    const [errors, setErrors] = useState<string[]>([]);
    const [message, setMessage] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);

    const load = async (from: "files" | "examples" = "files") => {
        const { body } = await request(`/admin/${from}/${name}`, password);
        setMissing(from === "files" && body.text === null);
        setText(body.text ?? null);
        setErrors([]);
        setMessage(null);
        return body.text as string | null;
    };

    const save = async (json: string, dryRun: boolean) => {
        setBusy(true);
        try {
            const { body } = await request(`/admin/files/${name}`, password, {
                method: "PUT",
                body: { text: json, dryRun },
            });
            setErrors(body.errors ?? (body.error ? [body.error] : []));
            if (body.ok) {
                setMessage(
                    dryRun
                        ? "No problems found."
                        : `${t("Saved.")} ${body.content?.ok ? t("The server uses the new version; new games start with it.") : t("The other file still has problems: see the status above.")}`,
                );
                if (!dryRun) setMissing(false);
            } else {
                setMessage(null);
            }
        } finally {
            setBusy(false);
        }
    };

    return { text, setText, missing, errors, message, busy, load, save };
};

const download = (name: string, text: string) => {
    const url = URL.createObjectURL(
        new Blob([text], { type: "application/json" }),
    );
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    a.click();
    URL.revokeObjectURL(url);
};

const FileActions = ({
    name,
    json,
    file,
    onLoadExample,
    raw,
    setRaw,
}: {
    name: FileName;
    json: () => string;
    file: ReturnType<typeof useFile>;
    onLoadExample: () => void;
    raw: boolean;
    setRaw: (raw: boolean) => void;
}) => (
    <div className="sticky bottom-0 flex flex-col gap-2 border-t bg-background py-2">
        {file.errors.length > 0 && (
            <ul className="list-disc rounded-md bg-red-500/10 py-2 pl-6 pr-2 text-xs">
                {file.errors.map((error) => (
                    <li key={error}>{error}</li>
                ))}
            </ul>
        )}
        {file.message && (
            <p className="rounded-md bg-green-500/10 p-2 text-xs">
                {file.message}
            </p>
        )}
        <div className="flex flex-wrap gap-2">
            <Button
                disabled={file.busy}
                onClick={() => file.save(json(), false)}
            >
                {t("Save")}
            </Button>
            <Button
                variant="outline"
                disabled={file.busy}
                onClick={() => file.save(json(), true)}
            >
                {t("Check")}
            </Button>
            <Button variant="outline" onClick={() => download(name, json())}>
                {t("Download")}
            </Button>
            <Button variant="ghost" onClick={() => setRaw(!raw)}>
                {raw ? t("Form") : t("JSON")}
            </Button>
            <Button variant="ghost" onClick={onLoadExample}>
                {t("Load example")}
            </Button>
        </div>
    </div>
);

/** Uitbreidingen: eigen sets kaarten die de spelleider per spel aan/uit zet. */
const ExpansionsEditor = ({
    expansions,
    setExpansions,
    cards,
    setCards,
}: {
    expansions: ExpansionForm[];
    setExpansions: (expansions: ExpansionForm[]) => void;
    cards: CardForm[];
    setCards: (cards: CardForm[]) => void;
}) => {
    const [name, setName] = useState("");
    return (
        <div className="flex flex-col gap-2 rounded-md border p-2">
            <div className="text-sm font-semibold">{t("Expansions")}</div>
            <p className="text-xs text-muted-foreground">
                {t(
                    "Cards without an expansion are the base game. The game leader turns expansions on or off per game in the lobby.",
                )}
            </p>
            {expansions.map((expansion, i) => {
                const count = cards
                    .filter((c) => c.expansion === expansion.id)
                    .reduce((n, c) => n + (c.count || 0), 0);
                return (
                    <div key={expansion.id} className="flex flex-col gap-1">
                        <div className="flex items-center gap-2">
                            <RawInput
                                value={expansion.name}
                                onChange={(e) =>
                                    setExpansions(
                                        expansions.map((x, j) =>
                                            j === i
                                                ? { ...x, name: e.target.value }
                                                : x,
                                        ),
                                    )
                                }
                            />
                            <span className="whitespace-nowrap text-xs text-muted-foreground">
                                {count} cards
                            </span>
                            <label className="flex items-center gap-1 whitespace-nowrap text-xs">
                                <input
                                    type="checkbox"
                                    checked={!!expansion.expert}
                                    onChange={(e) =>
                                        setExpansions(
                                            expansions.map((x, j) =>
                                                j === i
                                                    ? {
                                                          ...x,
                                                          expert:
                                                              e.target
                                                                  .checked ||
                                                              undefined,
                                                      }
                                                    : x,
                                            ),
                                        )
                                    }
                                />
                                {t("Expert mode")}
                            </label>
                            <Button
                                size="sm"
                                variant="outline"
                                onClick={() => {
                                    if (
                                        confirm(
                                            t(
                                                'Remove "{name}"? Its cards move to the base game.',
                                                { name: expansion.name },
                                            ),
                                        )
                                    ) {
                                        setExpansions(
                                            expansions.filter(
                                                (_, j) => j !== i,
                                            ),
                                        );
                                        setCards(
                                            cards.map((c) =>
                                                c.expansion === expansion.id
                                                    ? {
                                                          ...c,
                                                          expansion: undefined,
                                                      }
                                                    : c,
                                            ),
                                        );
                                    }
                                }}
                            >
                                ✕
                            </Button>
                        </div>
                        {expansion.expert && (
                            <RemoveBaseEditor
                                rows={expansion.removeBase ?? []}
                                onChange={(removeBase) =>
                                    setExpansions(
                                        expansions.map((x, j) =>
                                            j === i
                                                ? {
                                                      ...x,
                                                      removeBase:
                                                          removeBase.length
                                                              ? removeBase
                                                              : undefined,
                                                  }
                                                : x,
                                        ),
                                    )
                                }
                            />
                        )}
                    </div>
                );
            })}
            <form
                className="flex gap-2"
                onSubmit={(e) => {
                    e.preventDefault();
                    if (!name.trim()) return;
                    let id = slug(name);
                    for (let n = 2; expansions.some((x) => x.id === id); n++) {
                        id = `${slug(name)}-${n}`;
                    }
                    setExpansions([...expansions, { id, name: name.trim() }]);
                    setName("");
                }}
            >
                <RawInput
                    placeholder={t("New expansion name")}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                />
                <Button type="submit" variant="outline">
                    {t("Add")}
                </Button>
            </form>
        </div>
    );
};

const RemoveBaseEditor = ({
    rows,
    onChange,
}: {
    rows: { type: string; minutes?: number }[];
    onChange: (rows: { type: string; minutes?: number }[]) => void;
}) => (
    <div className="ml-2 flex flex-col gap-1 rounded-md border border-input p-2 text-xs">
        <span className="font-semibold">
            {t("Base cards removed from the deck in Expert mode")}
        </span>
        {rows.map((row, i) => (
            <div key={i} className="flex items-center gap-2">
                <select
                    className="h-9 rounded-md border border-input bg-background px-2"
                    value={row.type}
                    onChange={(e) =>
                        onChange(
                            rows.map((r, j) =>
                                j === i
                                    ? {
                                          type: e.target.value,
                                          minutes:
                                              e.target.value === "time-bonus"
                                                  ? r.minutes
                                                  : undefined,
                                      }
                                    : r,
                            ),
                        )
                    }
                >
                    <option value="curse">{t("Curse")}</option>
                    <option value="time-bonus">{t("Time bonus")}</option>
                    <option value="powerup">{t("Powerup")}</option>
                </select>
                {row.type === "time-bonus" && (
                    <NumberField
                        label={t(
                            "Only bonuses of this many minutes (empty = all)",
                        )}
                        optional
                        step={0.5}
                        value={row.minutes}
                        onChange={(minutes) =>
                            onChange(
                                rows.map((r, j) =>
                                    j === i ? { ...r, minutes } : r,
                                ),
                            )
                        }
                    />
                )}
                <Button
                    size="sm"
                    variant="outline"
                    onClick={() => onChange(rows.filter((_, j) => j !== i))}
                >
                    ✕
                </Button>
            </div>
        ))}
        <Button
            size="sm"
            variant="outline"
            onClick={() => onChange([...rows, { type: "curse" }])}
        >
            {t("Add")}
        </Button>
    </div>
);

const CardsTab = ({ password }: { password: string }) => {
    const file = useFile(password, "cards.json");
    const [cards, setCards] = useState<CardForm[]>([]);
    const [expansions, setExpansions] = useState<ExpansionForm[]>([]);
    const [open, setOpen] = useState<number | null>(null);
    const [raw, setRaw] = useState(false);
    const [rawText, setRawText] = useState("");

    const fromText = (text: string | null) => {
        try {
            const parsed = text ? JSON.parse(text) : { cards: [] };
            setCards(
                (parsed.cards ?? []).map((c: any) => ({
                    id: c.id ?? "",
                    title: c.title ?? "",
                    text: c.text ?? "",
                    count: c.count ?? 1,
                    effect: c.effect ?? defaultEffect("veto"),
                    cost: c.cost,
                    castingCost: c.castingCost,
                    variables: c.variables,
                    expansion: c.expansion,
                })),
            );
            setExpansions(parsed.expansions ?? []);
            setRawText(text ?? "");
        } catch {
            // Kapotte JSON: in JSON-weergave laten repareren.
            setRaw(true);
            setRawText(text ?? "");
        }
    };

    useEffect(() => {
        file.load().then(fromText);
    }, []);

    const json = () => (raw ? rawText : cardsToJson(cards, expansions));
    const deckSize = cards.reduce((n, c) => n + (c.count || 0), 0);

    return (
        <div className="flex flex-col gap-2">
            <p className="text-sm text-muted-foreground">
                {file.missing
                    ? t(
                          "There is no cards.json yet. Add your cards and save, or start from the example.",
                      )
                    : t("{unique} different cards, {deck} in the deck.", {
                          unique: cards.length,
                          deck: deckSize,
                      })}
            </p>
            {raw ? (
                <textarea
                    className="min-h-[60vh] rounded-md border border-input bg-background p-2 font-mono text-xs"
                    value={rawText}
                    onChange={(e) => setRawText(e.target.value)}
                />
            ) : (
                <>
                    <ExpansionsEditor
                        expansions={expansions}
                        setExpansions={setExpansions}
                        cards={cards}
                        setCards={setCards}
                    />
                    {cards.map((card, i) => (
                        <div key={i} className="rounded-md border p-2">
                            <button
                                className="flex w-full items-center justify-between gap-2 text-left"
                                onClick={() => setOpen(open === i ? null : i)}
                            >
                                <span>
                                    <span className="font-semibold">
                                        {card.title || t("(no title)")}
                                    </span>{" "}
                                    <span className="text-xs text-muted-foreground">
                                        ×{card.count} ·{" "}
                                        {EFFECTS[card.effect.kind]}
                                        {card.expansion &&
                                            ` · ${expansions.find((x) => x.id === card.expansion)?.name ?? card.expansion}`}
                                        {effectSummary(card) &&
                                            ` · ${effectSummary(card)}`}
                                    </span>
                                </span>
                                <span>{open === i ? "▲" : "▼"}</span>
                            </button>
                            {open === i && (
                                <>
                                    <CardEditor
                                        card={card}
                                        cards={cards}
                                        expansions={expansions}
                                        onChange={(changed) =>
                                            setCards(
                                                cards.map((c, j) =>
                                                    j === i ? changed : c,
                                                ),
                                            )
                                        }
                                    />
                                    <div className="flex gap-2 pt-2">
                                        <Button
                                            size="sm"
                                            variant="outline"
                                            onClick={() => {
                                                const copy = {
                                                    ...card,
                                                    id: uniqueId(
                                                        card.id,
                                                        cards,
                                                    ),
                                                };
                                                setCards([
                                                    ...cards.slice(0, i + 1),
                                                    copy,
                                                    ...cards.slice(i + 1),
                                                ]);
                                                setOpen(i + 1);
                                            }}
                                        >
                                            {t("Copy")}
                                        </Button>
                                        <Button
                                            size="sm"
                                            variant="outline"
                                            onClick={() => {
                                                if (
                                                    confirm(
                                                        t('Remove "{0}"?', {
                                                            0: card.title,
                                                        }),
                                                    )
                                                ) {
                                                    setCards(
                                                        cards.filter(
                                                            (_, j) => j !== i,
                                                        ),
                                                    );
                                                    setOpen(null);
                                                }
                                            }}
                                        >
                                            {t("Remove")}
                                        </Button>
                                    </div>
                                </>
                            )}
                        </div>
                    ))}
                    <Button
                        variant="outline"
                        onClick={() => {
                            const title = t("New card {n}", {
                                n: cards.length + 1,
                            });
                            setCards([
                                ...cards,
                                {
                                    id: uniqueId(slug(title), cards),
                                    title,
                                    text: "",
                                    count: 1,
                                    effect: defaultEffect("time-bonus"),
                                },
                            ]);
                            setOpen(cards.length);
                        }}
                    >
                        {t("Add card")}
                    </Button>
                </>
            )}
            <FileActions
                name="cards.json"
                json={json}
                file={file}
                raw={raw}
                setRaw={(next) => {
                    if (next) setRawText(cardsToJson(cards, expansions));
                    else fromText(rawText);
                    setRaw(next);
                }}
                onLoadExample={async () => {
                    if (
                        confirm(
                            t(
                                "Replace what you see with the example cards? Nothing is saved until you press Save.",
                            ),
                        )
                    ) {
                        fromText(await file.load("examples"));
                    }
                }}
            />
        </div>
    );
};

const RulesTab = ({ password }: { password: string }) => {
    const file = useFile(password, "rules.json");
    const [rules, setRules] = useState<any>(emptyRules());
    const [raw, setRaw] = useState(false);
    const [rawText, setRawText] = useState("");

    const fromText = (text: string | null) => {
        try {
            setRules(text ? JSON.parse(text) : emptyRules());
            setRawText(text ?? "");
        } catch {
            setRaw(true);
            setRawText(text ?? "");
        }
    };

    useEffect(() => {
        file.load().then(fromText);
    }, []);

    const json = () => (raw ? rawText : JSON.stringify(rules, null, 4));

    return (
        <div className="flex flex-col gap-2">
            {file.missing && (
                <p className="text-sm text-muted-foreground">
                    {t(
                        "There is no rules.json yet. Fill in the numbers from your rulebook and save.",
                    )}
                </p>
            )}
            {raw ? (
                <textarea
                    className="min-h-[60vh] rounded-md border border-input bg-background p-2 font-mono text-xs"
                    value={rawText}
                    onChange={(e) => setRawText(e.target.value)}
                />
            ) : (
                <RulesEditor rules={rules} onChange={setRules} />
            )}
            <FileActions
                name="rules.json"
                json={json}
                file={file}
                raw={raw}
                setRaw={(next) => {
                    if (next) setRawText(JSON.stringify(rules, null, 4));
                    else fromText(rawText);
                    setRaw(next);
                }}
                onLoadExample={async () => {
                    if (
                        confirm(
                            t(
                                "Replace what you see with the example rules (placeholder numbers)? Nothing is saved until you press Save.",
                            ),
                        )
                    ) {
                        fromText(await file.load("examples"));
                    }
                }}
            />
        </div>
    );
};

// ---------- Spellen ----------

const GamesTab = ({
    password,
    games,
    groups,
    refresh,
}: {
    password: string;
    games: any[];
    groups: any[];
    refresh: () => void;
}) => {
    const [days, setDays] = useState<number | undefined>(7);
    const ago = (at: number) => {
        const minutes = Math.round((Date.now() - at) / 60000);
        if (minutes < 60) return t("{n} min ago", { n: minutes });
        if (minutes < 48 * 60) {
            return t("{n} h ago", { n: Math.round(minutes / 60) });
        }
        return t("{n} days ago", { n: Math.round(minutes / 1440) });
    };
    return (
        <div className="flex flex-col gap-2">
            {groups.length > 0 && (
                <div className="flex flex-col gap-2 border-b pb-2">
                    <h2 className="font-semibold">{t("Play groups")}</h2>
                    {groups.map((group) => (
                        <div
                            key={group.code}
                            className="flex items-center justify-between gap-2 rounded-md border p-2 text-sm"
                        >
                            <div>
                                <span className="font-semibold">
                                    {group.name}
                                </span>{" "}
                                <span className="font-mono">{group.code}</span>
                                <div className="text-xs text-muted-foreground">
                                    {group.games} {t("games ·")} {group.rounds}{" "}
                                    {t("rounds")}
                                </div>
                            </div>
                            <Button
                                size="sm"
                                variant="outline"
                                onClick={async () => {
                                    if (
                                        confirm(
                                            t(
                                                "Delete play group {name}? Its standing is lost; the games stay.",
                                                { name: group.name },
                                            ),
                                        )
                                    ) {
                                        await request(
                                            `/admin/groups/${group.code}`,
                                            password,
                                            { method: "DELETE" },
                                        );
                                        refresh();
                                    }
                                }}
                            >
                                {t("Delete")}
                            </Button>
                        </div>
                    ))}
                </div>
            )}
            {games.length === 0 && (
                <p className="text-sm text-muted-foreground">
                    {t("No games.")}
                </p>
            )}
            {games.map((game) => (
                <div
                    key={game.code}
                    className="flex items-center justify-between gap-2 rounded-md border p-2 text-sm"
                >
                    <div>
                        <div>
                            <span className="font-mono font-semibold">
                                {game.code}
                            </span>{" "}
                            · {game.status}
                            {game.round ? ` · round ${game.round}` : ""}
                            {game.size ? ` · ${game.size}` : ""}
                            {game.groupCode ? ` · ${game.groupCode}` : ""}
                        </div>
                        <div className="text-xs text-muted-foreground">
                            {game.host ?? "?"} · {game.players} {t("players ·")}{" "}
                            {game.teams} {t("teams · changed")}{" "}
                            {ago(game.updatedAt)}
                        </div>
                    </div>
                    <Button
                        size="sm"
                        variant="outline"
                        onClick={async () => {
                            if (
                                confirm(
                                    t(
                                        "Delete game {code}? Everyone in it is sent out.",
                                        { code: game.code },
                                    ),
                                )
                            ) {
                                await request(
                                    `/admin/games/${game.code}`,
                                    password,
                                    { method: "DELETE" },
                                );
                                refresh();
                            }
                        }}
                    >
                        {t("Delete")}
                    </Button>
                </div>
            ))}
            <div className="flex items-end gap-2 border-t pt-2">
                <NumberField
                    label={t("Remove games unchanged for (days)")}
                    value={days}
                    onChange={setDays}
                />
                <Button
                    variant="outline"
                    disabled={days === undefined}
                    onClick={async () => {
                        const { body } = await request(
                            "/admin/purge",
                            password,
                            {
                                body: { days },
                            },
                        );
                        alert(
                            t("{0} game(s) removed.", { 0: body.removed ?? 0 }),
                        );
                        refresh();
                    }}
                >
                    {t("Clean up")}
                </Button>
            </div>
            <p className="text-xs text-muted-foreground">
                {t(
                    "Games unchanged for 14 days are also removed automatically.",
                )}
            </p>
        </div>
    );
};

// ---------- Back-ups ----------

const BackupsTab = ({ password }: { password: string }) => {
    const [backups, setBackups] = useState<any[] | null>(null);
    const [busy, setBusy] = useState(false);
    const [message, setMessage] = useState<string | null>(null);

    const load = async () => {
        const { status, body } = await request("/admin/backups", password);
        if (status === 200) setBackups(body.backups);
        else setMessage(body.error ?? "Error");
    };
    useEffect(() => {
        load();
    }, []);

    /** Terugzetten: bevestigen, server maakt eerst zelf een back-up en start opnieuw. */
    const restore = async (
        source: { name?: string; text?: string },
        label: string,
    ) => {
        if (
            !confirm(
                t(
                    "Restore {label}? All games, cards and rules are replaced by this backup. The server first makes a backup of the current state and then restarts; everyone is disconnected for a moment.",
                    { label },
                ),
            )
        )
            return;
        setBusy(true);
        setMessage(null);
        const { status, body } = await request(
            "/admin/backups/restore",
            password,
            { body: { ...source, confirm: true } },
        );
        if (status !== 200) {
            setBusy(false);
            setMessage(body.error ?? "Error");
            return;
        }
        setMessage(
            t(
                "Restoring. The server restarts; this page continues in a few seconds. Backup of the previous state: {name}.",
                { name: body.safetyBackup },
            ),
        );
        // Wachten tot de server weer antwoordt.
        for (let i = 0; i < 40; i++) {
            await new Promise((r) => setTimeout(r, 2000));
            try {
                const again = await request("/admin/backups", password);
                if (again.status === 200 && i > 1) {
                    setBackups(again.body.backups);
                    setMessage(t("Backup restored."));
                    break;
                }
            } catch {
                // server is nog bezig met herstarten
            }
        }
        setBusy(false);
    };

    const size = (bytes: number) =>
        bytes > 1e6
            ? `${(bytes / 1e6).toFixed(1)} MB`
            : `${Math.max(1, Math.round(bytes / 1e3))} kB`;

    return (
        <div className="flex flex-col gap-2">
            <p className="text-sm text-muted-foreground">
                {t(
                    "The server makes a backup every night of the games, cards, rules and notification keys, and keeps the latest ones.",
                )}
            </p>
            <div>
                <Button
                    disabled={busy}
                    onClick={async () => {
                        setBusy(true);
                        setMessage(null);
                        const { status, body } = await request(
                            "/admin/backups",
                            password,
                            { body: {} },
                        );
                        setBusy(false);
                        if (status !== 200) setMessage(body.error ?? "Error");
                        await load();
                    }}
                >
                    {t("Make a backup now")}
                </Button>
            </div>
            {message && <p className="text-sm text-red-500">{message}</p>}
            {backups?.length === 0 && (
                <p className="text-sm text-muted-foreground">
                    {t("No backups yet.")}
                </p>
            )}
            {backups?.map((backup) => (
                <div
                    key={backup.name}
                    className="flex items-center justify-between gap-2 rounded-md border p-2 text-sm"
                >
                    <div>
                        <div>{new Date(backup.createdAt).toLocaleString()}</div>
                        <div className="text-xs text-muted-foreground">
                            {size(backup.size)}
                        </div>
                    </div>
                    <Button
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onClick={() =>
                            restore(
                                { name: backup.name },
                                new Date(backup.createdAt).toLocaleString(),
                            )
                        }
                    >
                        {t("Restore")}
                    </Button>
                    <Button
                        size="sm"
                        variant="outline"
                        onClick={async () => {
                            const { status, body } = await request(
                                `/admin/backups/${backup.name}`,
                                password,
                            );
                            if (status === 200)
                                download(backup.name, body.text);
                            else setMessage(body.error ?? "Error");
                        }}
                    >
                        {t("Download")}
                    </Button>
                </div>
            ))}
            <label className="flex flex-col gap-1 border-t pt-2 text-sm">
                {t("Restore from a downloaded backup file")}
                <input
                    type="file"
                    accept="application/json,.json"
                    disabled={busy}
                    onChange={async (e) => {
                        const file = e.target.files?.[0];
                        e.target.value = "";
                        if (file)
                            restore({ text: await file.text() }, file.name);
                    }}
                />
            </label>
        </div>
    );
};

// ---------- Fouten van telefoons ----------

const FACES = ["😞", "🙁", "😐", "🙂", "😄"];

const FeedbackTab = ({ password }: { password: string }) => {
    const [items, setItems] = useState<any[] | null>(null);
    const [message, setMessage] = useState<string | null>(null);
    const load = async () => {
        const { status, body } = await request("/admin/feedback", password);
        if (status === 200) setItems(body.feedback);
        else setMessage(body.error ?? "Error");
    };
    useEffect(() => {
        load();
    }, []);
    const rated = (items ?? []).filter((f) => f.rating !== null);
    const average = rated.length
        ? (rated.reduce((sum, f) => sum + f.rating, 0) / rated.length).toFixed(
              1,
          )
        : null;
    return (
        <div className="flex flex-col gap-2">
            {message && <p className="text-sm text-red-600">{message}</p>}
            {items?.length === 0 && (
                <p className="text-sm text-muted-foreground">
                    {t("No feedback yet.")}
                </p>
            )}
            {average && (
                <p className="text-sm">
                    {t("Average rating: {average}", { average })}
                </p>
            )}
            {items?.map((f) => (
                <div key={f.id} className="rounded-md border p-2 text-sm">
                    <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold">
                            {f.rating ? FACES[f.rating - 1] : ""} {f.playerName}
                            {f.teamName ? ` (${f.teamName})` : ""}
                        </span>
                        <Button
                            size="sm"
                            variant="ghost"
                            onClick={async () => {
                                if (!confirm(t("Delete this feedback?")))
                                    return;
                                await request(
                                    `/admin/feedback/${f.id}`,
                                    password,
                                    { method: "DELETE" },
                                );
                                load();
                            }}
                        >
                            ✕
                        </Button>
                    </div>
                    <p className="text-xs text-muted-foreground">
                        {new Date(f.createdAt).toLocaleString()} · {f.gameCode}{" "}
                        ·{" "}
                        {f.round === null
                            ? t("General")
                            : t("Round {round}", { round: f.round })}
                        {f.role === "hider"
                            ? ` · ${t("Hider")}`
                            : f.role === "seeker"
                              ? ` · ${t("Seeker")}`
                              : ""}
                    </p>
                    {f.text && <p className="whitespace-pre-wrap">{f.text}</p>}
                </div>
            ))}
        </div>
    );
};

const ErrorsTab = ({ errors }: { errors: any[] }) => (
    <div className="flex flex-col gap-2">
        <p className="text-sm text-muted-foreground">
            {t(
                "Unexpected errors from players' phones since the server started (the latest 100). They are also in the server logs.",
            )}
        </p>
        {errors.length === 0 && (
            <p className="text-sm text-muted-foreground">{t("No errors.")}</p>
        )}
        {errors.map((error, i) => (
            <details key={i} className="rounded-md border p-2 text-sm">
                <summary className="cursor-pointer">
                    <span className="font-semibold">{error.message}</span>
                    <span className="text-xs text-muted-foreground">
                        {" "}
                        · {error.count}
                        {t("× · last")} {new Date(error.last).toLocaleString()}
                    </span>
                </summary>
                <div className="pt-1 text-xs text-muted-foreground">
                    {error.page} · {error.userAgent}
                </div>
                {error.stack && (
                    <pre className="overflow-x-auto whitespace-pre-wrap pt-1 text-xs">
                        {error.stack}
                    </pre>
                )}
            </details>
        ))}
    </div>
);

const OverpassStatus = ({ overpass }: { overpass: any }) => {
    if (!overpass) return null;
    const updated = overpass.dataTimestamp
        ? new Date(overpass.dataTimestamp)
        : null;
    // Het uurlijkse bijwerken loopt achter als de data > 3 uur oud is.
    const stale = updated
        ? Date.now() - updated.getTime() > 3 * 3600_000
        : false;
    return (
        <div
            className={cn(
                "rounded-md p-2 text-sm",
                !overpass.configured
                    ? "bg-muted"
                    : overpass.ok && !stale
                      ? "bg-green-500/10"
                      : "bg-red-500/10",
            )}
        >
            <p className="font-semibold">{t("Own Overpass server")}</p>
            {!overpass.configured ? (
                <p className="text-xs">
                    {t("Not configured (OVERPASS_URL is not set).")}
                </p>
            ) : !overpass.ok ? (
                <p className="text-xs">
                    {t(
                        "Not reachable (still importing, or the container is down):",
                    )}{" "}
                    {overpass.error}
                </p>
            ) : (
                <p className="text-xs">
                    {t("Reachable.")}{" "}
                    {updated
                        ? `${t("Data last updated")} ${updated.toLocaleString()}${stale ? ` (${t("more than 3 hours ago")})` : ""}.`
                        : t("No update time known yet.")}
                </p>
            )}
        </div>
    );
};

// ---------- Pagina ----------

export const AdminPanel = () => {
    const [password, setPassword] = useState(
        () => sessionStorage.getItem(PASSWORD_KEY) ?? "",
    );
    const [input, setInput] = useState("");
    const [status, setStatus] = useState<any>(null);
    const [error, setError] = useState<string | null>(null);
    const [tab, setTab] = useState<
        "cards" | "rules" | "games" | "backups" | "feedback" | "errors"
    >("cards");

    const refresh = async (pw = password) => {
        if (!pw) return;
        const { status: code, body } = await request("/admin/status", pw);
        if (code === 200) {
            setStatus(body);
            setError(null);
            setPassword(pw);
            sessionStorage.setItem(PASSWORD_KEY, pw);
        } else {
            setError(body.error ? body.error : `Error ${code}`);
            setPassword("");
            sessionStorage.removeItem(PASSWORD_KEY);
        }
    };

    useEffect(() => {
        refresh();
    }, []);

    if (!password || !status) {
        return (
            <div className="mx-auto flex max-w-sm flex-col gap-3 p-6">
                <h1 className="text-2xl font-semibold">{t("Game admin")}</h1>
                <form
                    className="flex flex-col gap-2"
                    onSubmit={(e) => {
                        e.preventDefault();
                        refresh(input);
                    }}
                >
                    <RawInput
                        type="password"
                        placeholder={t("Admin password")}
                        autoComplete="current-password"
                        value={input}
                        onChange={(e) => setInput(e.target.value)}
                    />
                    <Button type="submit">{t("Log in")}</Button>
                </form>
                {error && <p className="text-sm text-red-500">{error}</p>}
                <a
                    className="text-sm text-muted-foreground underline"
                    href={import.meta.env.BASE_URL}
                >
                    {t("Back to the map")}
                </a>
            </div>
        );
    }

    const content = status.content;
    return (
        <div className="mx-auto flex max-w-2xl flex-col gap-3 p-4">
            <div className="flex items-center justify-between">
                <h1 className="text-2xl font-semibold">{t("Game admin")}</h1>
                <div className="flex gap-2">
                    <Button
                        variant="ghost"
                        size="sm"
                        data-tutorial-id="tutorial-button"
                        onClick={openTutorialMenu}
                    >
                        {t("Tutorial")}
                    </Button>
                    <a
                        href={`${import.meta.env.BASE_URL.replace(/\/$/, "")}/planner`}
                    >
                        <Button variant="ghost" size="sm">
                            {t("Zone planner")}
                        </Button>
                    </a>
                    <a href={import.meta.env.BASE_URL}>
                        <Button variant="ghost" size="sm">
                            {t("Map")}
                        </Button>
                    </a>
                    <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                            sessionStorage.removeItem(PASSWORD_KEY);
                            setPassword("");
                            setStatus(null);
                        }}
                    >
                        {t("Log out")}
                    </Button>
                </div>
            </div>

            <div
                data-tutorial-id="admin-status"
                className={cn(
                    "rounded-md p-2 text-sm",
                    content.ok ? "bg-green-500/10" : "bg-red-500/10",
                )}
            >
                {content.ok ? (
                    <>
                        {t("Cards and rules are fine:")} {content.deckSize}{" "}
                        {t("cards in the deck")}
                        {content.sizes?.length
                            ? `, sizes ${content.sizes.map((s: any) => `${s.size} (${s.hidingMinutes} min)`).join(", ")}`
                            : ""}
                        .
                    </>
                ) : (
                    <>
                        <p className="font-semibold">
                            {t("Games cannot start yet:")}
                        </p>
                        <ul className="list-disc pl-5 text-xs">
                            {content.errors.map((e: string) => (
                                <li key={e}>{e}</li>
                            ))}
                        </ul>
                    </>
                )}
            </div>

            <div data-tutorial-id="admin-overpass">
                <OverpassStatus overpass={status.overpass} />
            </div>

            <div className="flex gap-1">
                {(
                    [
                        ["cards", "Cards"],
                        ["rules", "Rules"],
                        ["games", `Games (${status.games.length})`],
                        ["backups", t("Backups")],
                        ["feedback", t("Feedback")],
                        [
                            "errors",
                            `Errors (${status.clientErrors?.length ?? 0})`,
                        ],
                    ] as const
                ).map(([value, label]) => (
                    <Button
                        key={value}
                        data-tutorial-id={`admin-tab-${value}`}
                        variant={tab === value ? "default" : "outline"}
                        onClick={() => {
                            setTab(value);
                            refresh();
                        }}
                    >
                        {label}
                    </Button>
                ))}
            </div>

            {tab === "cards" && <CardsTab password={password} />}
            {tab === "rules" && <RulesTab password={password} />}
            {tab === "backups" && <BackupsTab password={password} />}
            {tab === "feedback" && <FeedbackTab password={password} />}
            {tab === "errors" && (
                <ErrorsTab errors={status.clientErrors ?? []} />
            )}
            {tab === "games" && (
                <GamesTab
                    password={password}
                    games={status.games}
                    groups={status.groups ?? []}
                    refresh={() => refresh()}
                />
            )}
        </div>
    );
};
