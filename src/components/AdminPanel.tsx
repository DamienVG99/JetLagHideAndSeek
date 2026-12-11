// Beheerpagina (/admin): kaarten en regels invoeren, spellen bekijken en
// opruimen. Alles gaat via de spelserver, met het beheerwachtwoord.
import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { RawInput } from "@/components/ui/input";
import { cn } from "@/lib/utils";

const API = `${import.meta.env.BASE_URL.replace(/\/$/, "")}/api`;
const PASSWORD_KEY = "adminPassword";

type ApiResult = { status: number; body: any };

const request = async (
    path: string,
    password: string,
    init: { method?: string; body?: unknown } = {},
): Promise<ApiResult> => {
    const res = await fetch(API + path, {
        method: init.method ?? (init.body ? "POST" : "GET"),
        headers: {
            "Content-Type": "application/json",
            "X-Admin-Password": password,
        },
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
    return { status: res.status, body: await res.json().catch(() => ({})) };
};

// ---------- Kaarten ----------

const EFFECTS = {
    "time-bonus": "Time bonus",
    veto: "Veto question",
    randomize: "Randomize question",
    duplicate: "Duplicate a card",
    move: "Move",
    "discard-draw": "Discard and draw",
    "expand-hand": "Bigger hand",
    curse: "Curse",
} as const;
type EffectKind = keyof typeof EFFECTS;

type CardForm = {
    id: string;
    title: string;
    text: string;
    count: number;
    effect: { kind: EffectKind; [key: string]: unknown };
    cost?: { discard: number };
    /** Uitbreiding; leeg = basisspel. */
    expansion?: string;
};
type ExpansionForm = { id: string; name: string };

const typeOf = (kind: EffectKind) =>
    kind === "time-bonus"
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

/** Standaardvelden per effect, zodat een nieuwe kaart meteen klopt. */
const defaultEffect = (kind: EffectKind): CardForm["effect"] => {
    switch (kind) {
        case "time-bonus":
            return { kind, minutes: 1 };
        case "discard-draw":
            return { kind, discard: 1, draw: 1 };
        case "expand-hand":
            return { kind, extra: 1 };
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
                Title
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
                Text
                <textarea
                    className="min-h-20 rounded-md border border-input bg-background px-3 py-2 text-sm"
                    value={card.text}
                    onChange={(e) => set({ text: e.target.value })}
                />
            </label>
            <div className="grid grid-cols-2 gap-2">
                <NumberField
                    label="Copies in deck"
                    min={1}
                    value={card.count}
                    onChange={(count) => set({ count: count ?? 1 })}
                />
                <label className="flex flex-col gap-1 text-sm">
                    What it does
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
                <NumberField
                    label="Minutes added to the score"
                    step={0.5}
                    value={card.effect.minutes as number}
                    onChange={(minutes) => setEffect({ minutes })}
                />
            )}
            {kind === "discard-draw" && (
                <div className="grid grid-cols-2 gap-2">
                    <NumberField
                        label="Discard"
                        value={card.effect.discard as number}
                        onChange={(discard) => setEffect({ discard })}
                    />
                    <NumberField
                        label="Draw"
                        value={card.effect.draw as number}
                        onChange={(draw) => setEffect({ draw })}
                    />
                </div>
            )}
            {kind === "expand-hand" && (
                <NumberField
                    label="Extra cards in hand"
                    min={1}
                    value={card.effect.extra as number}
                    onChange={(extra) => setEffect({ extra })}
                />
            )}
            {kind === "curse" && (
                <>
                    <NumberField
                        label="Duration in minutes (empty: until done)"
                        optional
                        step={0.5}
                        value={card.effect.durationMinutes as number}
                        onChange={(durationMinutes) =>
                            setEffect({ durationMinutes })
                        }
                    />
                    <CheckField
                        label="Seekers cannot ask questions while it runs"
                        checked={!!card.effect.blocksQuestions}
                        onChange={(blocksQuestions) =>
                            setEffect({ blocksQuestions })
                        }
                    />
                    <CheckField
                        label="Seekers must complete a task (hiders confirm)"
                        checked={!!card.effect.requiresCompletion}
                        onChange={(requiresCompletion) =>
                            setEffect({ requiresCompletion })
                        }
                    />
                </>
            )}
            {kind !== "time-bonus" && (
                <NumberField
                    label="Cost: cards to discard first"
                    value={card.cost?.discard ?? 0}
                    onChange={(discard) =>
                        set({ cost: discard ? { discard } : undefined })
                    }
                />
            )}
            {expansions.length > 0 && (
                <label className="flex flex-col gap-1 text-sm">
                    Belongs to
                    <select
                        className="h-10 rounded-md border border-input bg-background px-2 text-sm"
                        value={card.expansion ?? ""}
                        onChange={(e) =>
                            set({ expansion: e.target.value || undefined })
                        }
                    >
                        <option value="">Base game</option>
                        {expansions.map((expansion) => (
                            <option key={expansion.id} value={expansion.id}>
                                {expansion.name}
                            </option>
                        ))}
                    </select>
                </label>
            )}
            <label className="flex flex-col gap-1 text-sm">
                Id (used inside the app)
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
        case "time-bonus":
            return `+${e.minutes} min`;
        case "discard-draw":
            return `discard ${e.discard}, draw ${e.draw}`;
        case "expand-hand":
            return `+${e.extra} hand`;
        case "curse":
            return [
                e.durationMinutes ? `${e.durationMinutes} min` : null,
                e.blocksQuestions ? "blocks questions" : null,
                e.requiresCompletion ? "task" : null,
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

const emptyRules = () => ({
    hidingMinutes: undefined,
    handLimit: undefined,
    uniqueQuestions: false,
    categories: Object.fromEntries(
        CATEGORIES.map((c) => [
            c,
            { draw: undefined, keep: undefined, answerMinutes: undefined },
        ]),
    ),
});

const RulesEditor = ({
    rules,
    onChange,
}: {
    rules: any;
    onChange: (rules: any) => void;
}) => {
    const set = (changes: Record<string, unknown>) =>
        onChange({ ...rules, ...changes });
    const setCategory = (category: string, changes: Record<string, unknown>) =>
        set({
            categories: {
                ...rules.categories,
                [category]: { ...rules.categories?.[category], ...changes },
            },
        });
    const setSize = (size: string, changes: Record<string, unknown> | null) => {
        const sizes = { ...(rules.sizes ?? {}) };
        if (changes === null) delete sizes[size];
        else sizes[size] = { ...sizes[size], ...changes };
        set({ sizes: Object.keys(sizes).length ? sizes : undefined });
    };
    return (
        <div className="flex flex-col gap-4">
            <div className="grid grid-cols-2 gap-2">
                <NumberField
                    label="Hiding time (minutes)"
                    step={0.5}
                    value={rules.hidingMinutes}
                    onChange={(hidingMinutes) => set({ hidingMinutes })}
                />
                <NumberField
                    label="Hand limit"
                    min={1}
                    value={rules.handLimit}
                    onChange={(handLimit) => set({ handLimit })}
                />
            </div>
            <CheckField
                label="The same question (kind and value) only once per round"
                checked={!!rules.uniqueQuestions}
                onChange={(uniqueQuestions) => set({ uniqueQuestions })}
            />

            <div className="flex flex-col gap-2">
                <h3 className="font-semibold">Per question category</h3>
                {CATEGORIES.map((category) => {
                    const c = rules.categories?.[category] ?? {};
                    return (
                        <div key={category} className="rounded-md border p-2">
                            <div className="pb-1 text-sm font-semibold capitalize">
                                {category}
                            </div>
                            <div className="grid grid-cols-3 gap-2">
                                <NumberField
                                    label="Draw"
                                    value={c.draw}
                                    onChange={(draw) =>
                                        setCategory(category, { draw })
                                    }
                                />
                                <NumberField
                                    label="Keep"
                                    value={c.keep}
                                    onChange={(keep) =>
                                        setCategory(category, { keep })
                                    }
                                />
                                <NumberField
                                    label="Answer min"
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

            <div className="flex flex-col gap-2">
                <h3 className="font-semibold">Game sizes</h3>
                <p className="text-xs text-muted-foreground">
                    Turn sizes on to let the game leader pick one in the lobby.
                    Empty fields use the general rules above.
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
                                        label="Hiding time (minutes)"
                                        optional
                                        step={0.5}
                                        value={s.hidingMinutes}
                                        onChange={(hidingMinutes) =>
                                            setSize(size, { hidingMinutes })
                                        }
                                    />
                                    <NumberField
                                        label="Hand limit"
                                        optional
                                        min={1}
                                        value={s.handLimit}
                                        onChange={(handLimit) =>
                                            setSize(size, { handLimit })
                                        }
                                    />
                                </div>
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
                        : `Saved. ${body.content?.ok ? "The server uses the new version; new games start with it." : "The other file still has problems: see the status above."}`,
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
                Save
            </Button>
            <Button
                variant="outline"
                disabled={file.busy}
                onClick={() => file.save(json(), true)}
            >
                Check
            </Button>
            <Button variant="outline" onClick={() => download(name, json())}>
                Download
            </Button>
            <Button variant="ghost" onClick={() => setRaw(!raw)}>
                {raw ? "Form" : "JSON"}
            </Button>
            <Button variant="ghost" onClick={onLoadExample}>
                Load example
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
            <div className="text-sm font-semibold">Expansions</div>
            <p className="text-xs text-muted-foreground">
                Cards without an expansion are the base game. The game leader
                turns expansions on or off per game in the lobby.
            </p>
            {expansions.map((expansion, i) => {
                const count = cards
                    .filter((c) => c.expansion === expansion.id)
                    .reduce((n, c) => n + (c.count || 0), 0);
                return (
                    <div key={expansion.id} className="flex items-center gap-2">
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
                        <Button
                            size="sm"
                            variant="outline"
                            onClick={() => {
                                if (
                                    confirm(
                                        `Remove "${expansion.name}"? Its cards move to the base game.`,
                                    )
                                ) {
                                    setExpansions(
                                        expansions.filter((_, j) => j !== i),
                                    );
                                    setCards(
                                        cards.map((c) =>
                                            c.expansion === expansion.id
                                                ? { ...c, expansion: undefined }
                                                : c,
                                        ),
                                    );
                                }
                            }}
                        >
                            ✕
                        </Button>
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
                    placeholder="New expansion name"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                />
                <Button type="submit" variant="outline">
                    Add
                </Button>
            </form>
        </div>
    );
};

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
                    ? "There is no cards.json yet. Add your cards and save, or start from the example."
                    : `${cards.length} different cards, ${deckSize} in the deck.`}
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
                                        {card.title || "(no title)"}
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
                                            Copy
                                        </Button>
                                        <Button
                                            size="sm"
                                            variant="outline"
                                            onClick={() => {
                                                if (
                                                    confirm(
                                                        `Remove "${card.title}"?`,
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
                                            Remove
                                        </Button>
                                    </div>
                                </>
                            )}
                        </div>
                    ))}
                    <Button
                        variant="outline"
                        onClick={() => {
                            const title = `New card ${cards.length + 1}`;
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
                        Add card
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
                            "Replace what you see with the example cards? Nothing is saved until you press Save.",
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
                    There is no rules.json yet. Fill in the numbers from your
                    rulebook and save.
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
                            "Replace what you see with the example rules (placeholder numbers)? Nothing is saved until you press Save.",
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
    refresh,
}: {
    password: string;
    games: any[];
    refresh: () => void;
}) => {
    const [days, setDays] = useState<number | undefined>(7);
    const ago = (at: number) => {
        const minutes = Math.round((Date.now() - at) / 60000);
        if (minutes < 60) return `${minutes} min ago`;
        if (minutes < 48 * 60) return `${Math.round(minutes / 60)} h ago`;
        return `${Math.round(minutes / 1440)} days ago`;
    };
    return (
        <div className="flex flex-col gap-2">
            {games.length === 0 && (
                <p className="text-sm text-muted-foreground">No games.</p>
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
                        </div>
                        <div className="text-xs text-muted-foreground">
                            {game.host ?? "?"} · {game.players} players ·{" "}
                            {game.teams} teams · changed {ago(game.updatedAt)}
                        </div>
                    </div>
                    <Button
                        size="sm"
                        variant="outline"
                        onClick={async () => {
                            if (
                                confirm(
                                    `Delete game ${game.code}? Everyone in it is sent out.`,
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
                        Delete
                    </Button>
                </div>
            ))}
            <div className="flex items-end gap-2 border-t pt-2">
                <NumberField
                    label="Remove games unchanged for (days)"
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
                        alert(`${body.removed ?? 0} game(s) removed.`);
                        refresh();
                    }}
                >
                    Clean up
                </Button>
            </div>
            <p className="text-xs text-muted-foreground">
                Games unchanged for 14 days are also removed automatically.
            </p>
        </div>
    );
};

// ---------- Fouten van telefoons ----------

const ErrorsTab = ({ errors }: { errors: any[] }) => (
    <div className="flex flex-col gap-2">
        <p className="text-sm text-muted-foreground">
            Unexpected errors from players&apos; phones since the server started
            (the latest 100). They are also in the server logs.
        </p>
        {errors.length === 0 && (
            <p className="text-sm text-muted-foreground">No errors.</p>
        )}
        {errors.map((error, i) => (
            <details key={i} className="rounded-md border p-2 text-sm">
                <summary className="cursor-pointer">
                    <span className="font-semibold">{error.message}</span>
                    <span className="text-xs text-muted-foreground">
                        {" "}
                        · {error.count}× · last{" "}
                        {new Date(error.last).toLocaleString()}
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

// ---------- Pagina ----------

export const AdminPanel = () => {
    const [password, setPassword] = useState(
        () => sessionStorage.getItem(PASSWORD_KEY) ?? "",
    );
    const [input, setInput] = useState("");
    const [status, setStatus] = useState<any>(null);
    const [error, setError] = useState<string | null>(null);
    const [tab, setTab] = useState<"cards" | "rules" | "games" | "errors">(
        "cards",
    );

    const refresh = async (pw = password) => {
        if (!pw) return;
        const { status: code, body } = await request("/admin/status", pw);
        if (code === 200) {
            setStatus(body);
            setError(null);
            setPassword(pw);
            sessionStorage.setItem(PASSWORD_KEY, pw);
        } else {
            setError(body.error ?? `Error ${code}`);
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
                <h1 className="text-2xl font-semibold">Game admin</h1>
                <form
                    className="flex flex-col gap-2"
                    onSubmit={(e) => {
                        e.preventDefault();
                        refresh(input);
                    }}
                >
                    <RawInput
                        type="password"
                        placeholder="Admin password"
                        autoComplete="current-password"
                        value={input}
                        onChange={(e) => setInput(e.target.value)}
                    />
                    <Button type="submit">Log in</Button>
                </form>
                {error && <p className="text-sm text-red-500">{error}</p>}
                <a
                    className="text-sm text-muted-foreground underline"
                    href={import.meta.env.BASE_URL}
                >
                    Back to the map
                </a>
            </div>
        );
    }

    const content = status.content;
    return (
        <div className="mx-auto flex max-w-2xl flex-col gap-3 p-4">
            <div className="flex items-center justify-between">
                <h1 className="text-2xl font-semibold">Game admin</h1>
                <div className="flex gap-2">
                    <a href={import.meta.env.BASE_URL}>
                        <Button variant="ghost" size="sm">
                            Map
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
                        Log out
                    </Button>
                </div>
            </div>

            <div
                className={cn(
                    "rounded-md p-2 text-sm",
                    content.ok ? "bg-green-500/10" : "bg-red-500/10",
                )}
            >
                {content.ok ? (
                    <>
                        Cards and rules are fine: {content.deckSize} cards in
                        the deck
                        {content.sizes?.length
                            ? `, sizes ${content.sizes.map((s: any) => `${s.size} (${s.hidingMinutes} min)`).join(", ")}`
                            : ""}
                        .
                    </>
                ) : (
                    <>
                        <p className="font-semibold">Games cannot start yet:</p>
                        <ul className="list-disc pl-5 text-xs">
                            {content.errors.map((e: string) => (
                                <li key={e}>{e}</li>
                            ))}
                        </ul>
                    </>
                )}
            </div>

            <div className="flex gap-1">
                {(
                    [
                        ["cards", "Cards"],
                        ["rules", "Rules"],
                        ["games", `Games (${status.games.length})`],
                        [
                            "errors",
                            `Errors (${status.clientErrors?.length ?? 0})`,
                        ],
                    ] as const
                ).map(([value, label]) => (
                    <Button
                        key={value}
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
            {tab === "errors" && (
                <ErrorsTab errors={status.clientErrors ?? []} />
            )}
            {tab === "games" && (
                <GamesTab
                    password={password}
                    games={status.games}
                    refresh={() => refresh()}
                />
            )}
        </div>
    );
};
