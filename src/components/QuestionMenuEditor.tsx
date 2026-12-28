// Beheerpagina: het vragenmenu (`questionMenu` in rules.json). Per categorie
// een lijst vaste vragen; de zoekers zien ze als knoppen in het vragenmenu.
import { Button } from "@/components/ui/button";
import { RawInput } from "@/components/ui/input";
import { t } from "@/i18n";
import {
    ADMIN_LEVEL_TYPES,
    ADMIN_LEVELS,
    MAP_MENU_CATEGORIES,
    MENU_TYPES,
    type QuestionMenu,
} from "@/lib/question-menu";

const SIZES = ["small", "medium", "large"] as const;
const SIZE_SHORT = { small: "S", medium: "M", large: "L" };
const UNITS = {
    kilometers: t("Kilometers"),
    meters: t("Meters"),
    miles: t("Miles"),
};
const TITLES: Record<string, string> = {
    radius: t("Radius"),
    thermometer: t("Thermometer"),
    tentacles: t("Tentacles"),
    matching: t("Matching"),
    measuring: t("Measuring"),
    photo: t("Photo"),
};

type Row = Record<string, any>;
type List = keyof Omit<QuestionMenu, "customPhoto" | "weather">;

const selectClass =
    "h-9 rounded-md border border-input bg-background px-2 text-sm";

/** Lege velden niet opslaan (`undefined` hoort niet in rules.json). */
const clean = (row: Row) =>
    Object.fromEntries(
        Object.entries(row).filter(([, value]) => value !== undefined),
    );

const NEW_ROW: Record<List, () => Row> = {
    radius: () => ({ radius: 1, unit: "kilometers" }),
    thermometer: () => ({ distance: 1, unit: "kilometers" }),
    tentacles: () => ({
        locationType: Object.keys(MENU_TYPES.tentacles())[0],
        radius: 1,
        unit: "kilometers",
    }),
    matching: () => ({ type: Object.keys(MENU_TYPES.matching())[0] }),
    measuring: () => ({ type: Object.keys(MENU_TYPES.measuring())[0] }),
    photo: () => ({
        id: `foto-${Date.now().toString(36)}`,
        text: "",
    }),
};

const Num = ({
    value,
    onChange,
}: {
    value: number | undefined;
    onChange: (n: number | undefined) => void;
}) => (
    <RawInput
        type="number"
        inputMode="decimal"
        min={0}
        step="any"
        className="h-9 w-20"
        value={value ?? ""}
        onChange={(e) =>
            onChange(e.target.value === "" ? undefined : Number(e.target.value))
        }
    />
);

const TypeSelect = ({
    options,
    value,
    onChange,
}: {
    options: Record<string, string>;
    value: string;
    onChange: (value: string) => void;
}) => (
    <select
        className={`${selectClass} min-w-0 flex-1`}
        value={value}
        onChange={(e) => onChange(e.target.value)}
    >
        {!(value in options) && <option value={value}>{value}</option>}
        {Object.entries(options).map(([key, label]) => (
            <option key={key} value={key}>
                {t(label)}
            </option>
        ))}
    </select>
);

const UnitSelect = ({
    value,
    onChange,
}: {
    value: string;
    onChange: (value: string) => void;
}) => (
    <select
        className={selectClass}
        value={value}
        onChange={(e) => onChange(e.target.value)}
    >
        {Object.entries(UNITS).map(([key, label]) => (
            <option key={key} value={key}>
                {label}
            </option>
        ))}
    </select>
);

/** Bij welke spelgroottes de vraag in het menu staat; niets aan = altijd. */
const SizeToggles = ({
    value,
    onChange,
}: {
    value: string[] | undefined;
    onChange: (value: string[] | undefined) => void;
}) => (
    <div className="flex gap-1" title={t("Only in these game sizes")}>
        {SIZES.map((size) => {
            const on = !!value?.includes(size);
            return (
                <button
                    key={size}
                    type="button"
                    className={`h-9 w-7 rounded-md border text-xs ${on ? "border-primary bg-primary/20" : "text-muted-foreground"}`}
                    onClick={() => {
                        const next = on
                            ? (value ?? []).filter((s) => s !== size)
                            : [...(value ?? []), size];
                        onChange(next.length ? next : undefined);
                    }}
                >
                    {SIZE_SHORT[size]}
                </button>
            );
        })}
    </div>
);

const RowFields = ({
    list,
    row,
    set,
}: {
    list: List;
    row: Row;
    set: (changes: Row) => void;
}) => {
    switch (list) {
        case "radius":
            return (
                <>
                    {!row.free && (
                        <>
                            <Num
                                value={row.radius}
                                onChange={(radius) => set({ radius })}
                            />
                            <UnitSelect
                                value={row.unit}
                                onChange={(unit) => set({ unit })}
                            />
                        </>
                    )}
                    <label className="flex items-center gap-1 text-sm">
                        <input
                            type="checkbox"
                            checked={!!row.free}
                            onChange={(e) =>
                                set(
                                    e.target.checked
                                        ? {
                                              free: true,
                                              radius: undefined,
                                              unit: undefined,
                                          }
                                        : {
                                              free: undefined,
                                              radius: 1,
                                              unit: "kilometers",
                                          },
                                )
                            }
                        />
                        {t("Free choice")}
                    </label>
                </>
            );
        case "thermometer":
            return (
                <>
                    <Num
                        value={row.distance}
                        onChange={(distance) => set({ distance })}
                    />
                    <UnitSelect
                        value={row.unit}
                        onChange={(unit) => set({ unit })}
                    />
                </>
            );
        case "tentacles":
            return (
                <>
                    <TypeSelect
                        options={MENU_TYPES.tentacles()}
                        value={row.locationType}
                        onChange={(locationType) => set({ locationType })}
                    />
                    <Num
                        value={row.radius}
                        onChange={(radius) => set({ radius })}
                    />
                    <UnitSelect
                        value={row.unit}
                        onChange={(unit) => set({ unit })}
                    />
                </>
            );
        case "matching":
        case "measuring":
            return (
                <>
                    <TypeSelect
                        options={MENU_TYPES[list]()}
                        value={row.type}
                        onChange={(type) =>
                            set({
                                type,
                                ...(ADMIN_LEVEL_TYPES.includes(type)
                                    ? {}
                                    : { adminLevel: undefined }),
                            })
                        }
                    />
                    {list === "matching" &&
                        ["same-longitude", "same-latitude"].includes(
                            row.type,
                        ) && (
                            <RawInput
                                type="number"
                                min={0}
                                max={3}
                                className="h-9 w-16"
                                aria-label={t("Extra decimals")}
                                title={t("Extra decimals")}
                                value={row.precision ?? 0}
                                onChange={(e) =>
                                    set({
                                        precision: Number(e.target.value) || 0,
                                    })
                                }
                            />
                        )}
                    {ADMIN_LEVEL_TYPES.includes(row.type) && (
                        <select
                            className={selectClass}
                            aria-label={t("Administrative level")}
                            value={row.adminLevel ?? ""}
                            onChange={(e) =>
                                set({
                                    adminLevel: e.target.value
                                        ? Number(e.target.value)
                                        : undefined,
                                })
                            }
                        >
                            <option value="">{t("Level: default")}</option>
                            {ADMIN_LEVELS.map((level) => (
                                <option key={level} value={level}>
                                    {t("level {n}", { n: level })}
                                </option>
                            ))}
                        </select>
                    )}
                </>
            );
        case "photo":
            return (
                <>
                    <RawInput
                        className="h-9 min-w-0 flex-1"
                        maxLength={200}
                        placeholder={t("A photo of…")}
                        value={row.text}
                        onChange={(e) => set({ text: e.target.value })}
                    />
                    <select
                        className={selectClass}
                        aria-label={t("Proof")}
                        value={row.proof ?? "photo"}
                        onChange={(e) =>
                            set({
                                proof:
                                    e.target.value === "photo"
                                        ? undefined
                                        : e.target.value,
                            })
                        }
                    >
                        <option value="photo">{t("Photo")}</option>
                        <option value="video">{t("Video")}</option>
                        <option value="photo-or-video">
                            {t("Photo or video")}
                        </option>
                    </select>
                    <RawInput
                        type="number"
                        min={1}
                        max={20}
                        className="h-9 w-16"
                        aria-label={t("Files needed")}
                        value={row.count ?? 1}
                        onChange={(e) =>
                            set({
                                count:
                                    Number(e.target.value) > 1
                                        ? Number(e.target.value)
                                        : undefined,
                            })
                        }
                    />
                    <select
                        className={selectClass}
                        aria-label={t("Random spot")}
                        value={row.randomSpot?.unit ?? ""}
                        onChange={(e) =>
                            set({
                                randomSpot: e.target.value
                                    ? {
                                          max: 4,
                                          ...row.randomSpot,
                                          unit: e.target.value,
                                      }
                                    : undefined,
                            })
                        }
                    >
                        <option value="">{t("No random spot")}</option>
                        <option value="meters">{t("Random spot")} (m)</option>
                        <option value="feet">{t("Random spot")} (ft)</option>
                    </select>
                    {row.randomSpot &&
                        typeof row.randomSpot.max === "number" && (
                            <RawInput
                                type="number"
                                min={0}
                                max={100}
                                className="h-9 w-16"
                                aria-label={t(
                                    "Random spot: furthest distance (× 100)",
                                )}
                                value={row.randomSpot.max}
                                onChange={(e) =>
                                    set({
                                        randomSpot: {
                                            ...row.randomSpot,
                                            max: Math.max(
                                                0,
                                                Math.round(
                                                    Number(e.target.value),
                                                ),
                                            ),
                                        },
                                    })
                                }
                            />
                        )}
                </>
            );
    }
};

export const QuestionMenuEditor = ({
    value,
    onChange,
}: {
    value: Partial<QuestionMenu> | undefined;
    onChange: (value: Partial<QuestionMenu> | undefined) => void;
}) => {
    const menu = value ?? {};
    const setList = (list: List, rows: Row[]) => {
        const next: Record<string, unknown> = { ...menu, [list]: rows };
        if (!rows.length) delete next[list];
        const empty = Object.keys(next).every(
            (k) => k === "customPhoto" && next[k] !== false,
        );
        onChange(empty ? undefined : (next as Partial<QuestionMenu>));
    };
    return (
        <div className="flex flex-col gap-3">
            <h3 className="font-semibold">{t("Question menu")}</h3>
            <p className="text-xs text-muted-foreground">
                {t(
                    "Fixed questions per category. Seekers add them with one tap from the question menu. S, M and L limit a question to those game sizes; none selected means every size.",
                )}
            </p>
            {[...MAP_MENU_CATEGORIES, "photo" as const].map((list) => {
                const rows = (menu[list] ?? []) as Row[];
                return (
                    <div
                        key={list}
                        className="flex flex-col gap-1 rounded-md border p-2"
                    >
                        <div className="text-sm font-semibold">
                            {TITLES[list]}
                        </div>
                        {rows.map((row, i) => (
                            <div
                                key={row.id ?? i}
                                className="flex flex-wrap items-center gap-1"
                            >
                                <RowFields
                                    list={list}
                                    row={row}
                                    set={(changes) =>
                                        setList(
                                            list,
                                            rows.map((r, j) =>
                                                j === i
                                                    ? clean({
                                                          ...r,
                                                          ...changes,
                                                      })
                                                    : r,
                                            ),
                                        )
                                    }
                                />
                                <SizeToggles
                                    value={row.sizes}
                                    onChange={(sizes) => {
                                        const next = { ...row, sizes };
                                        if (!sizes) delete next.sizes;
                                        setList(
                                            list,
                                            rows.map((r, j) =>
                                                j === i ? next : r,
                                            ),
                                        );
                                    }}
                                />
                                <Button
                                    size="sm"
                                    variant="ghost"
                                    aria-label={t("Remove")}
                                    onClick={() =>
                                        setList(
                                            list,
                                            rows.filter((_, j) => j !== i),
                                        )
                                    }
                                >
                                    ×
                                </Button>
                            </div>
                        ))}
                        <Button
                            size="sm"
                            variant="outline"
                            className="self-start"
                            onClick={() =>
                                setList(list, [...rows, NEW_ROW[list]()])
                            }
                        >
                            {t("Add question")}
                        </Button>
                        {list === "photo" && (
                            <label className="flex items-center gap-2 pt-1 text-sm">
                                <input
                                    type="checkbox"
                                    checked={menu.customPhoto ?? true}
                                    onChange={(e) =>
                                        onChange({
                                            ...menu,
                                            customPhoto: e.target.checked,
                                        })
                                    }
                                />
                                {t(
                                    "Seekers may also type their own photo question",
                                )}
                            </label>
                        )}
                    </div>
                );
            })}
        </div>
    );
};
