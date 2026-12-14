import { useStore } from "@nanostores/react";

import { Button } from "@/components/ui/button";
import { t } from "@/i18n";
import { gameState } from "@/lib/game-core";
import {
    MAP_MENU_CATEGORIES,
    presetLabel,
    presetSubject,
} from "@/lib/question-menu";

/** Naam van een categorie, voor de kopjes. */
const TITLE: Record<string, string> = {
    radius: "Radius",
    tentacles: "Tentacles",
    matching: "Matching",
    measuring: "Measuring",
};

/**
 * Keuzelijst voor curses die vragen uitsluiten: de vaste vragen uit het menu
 * (thermometer en vrije straal hebben geen vaste soort), hoogstens één per
 * categorie.
 */
export const ExcludeQuestions = ({
    count,
    selected,
    onChange,
}: {
    count: number;
    selected: string[];
    onChange: (subjects: string[]) => void;
}) => {
    const $game = useStore(gameState);
    const menu = $game?.rules?.questionMenu;
    const asked = new Set(
        $game?.round?.asked.filter((q) => !q.expired).map((q) => q.subject) ??
            [],
    );
    const category = (subject: string) => subject.split(":")[0];

    const toggle = (subject: string) => {
        if (selected.includes(subject)) {
            onChange(selected.filter((s) => s !== subject));
        } else {
            onChange(
                [
                    ...selected.filter(
                        (s) => category(s) !== category(subject),
                    ),
                    subject,
                ].slice(-count),
            );
        }
    };

    const groups = MAP_MENU_CATEGORIES.filter((c) => c !== "thermometer")
        .map((c) => ({
            title: TITLE[c],
            items: (menu?.[c] ?? []).flatMap((preset: any) => {
                const subject = presetSubject(c, preset);
                return subject && !asked.has(subject)
                    ? [{ subject, label: presetLabel(c, preset) }]
                    : [];
            }),
        }))
        .concat({
            title: "Photo",
            items: (menu?.photo ?? []).flatMap((q) =>
                asked.has(`photo:${q.id}`)
                    ? []
                    : [{ subject: `photo:${q.id}`, label: q.text }],
            ),
        })
        .filter((g) => g.items.length);

    return (
        <div className="flex flex-col gap-2">
            <p className="text-sm">
                {t(
                    "Choose {n} questions from different categories that the seekers can no longer ask ({chosen}/{n}):",
                    { n: count, chosen: selected.length },
                )}
            </p>
            {groups.map((group) => (
                <div key={group.title} className="flex flex-col gap-1">
                    <div className="text-sm font-semibold">
                        {t(group.title)}
                    </div>
                    <div className="grid grid-cols-2 gap-1">
                        {group.items.map((item) => (
                            <Button
                                key={item.subject}
                                size="sm"
                                variant={
                                    selected.includes(item.subject)
                                        ? "default"
                                        : "outline"
                                }
                                className="h-auto whitespace-normal"
                                onClick={() => toggle(item.subject)}
                            >
                                {item.label}
                            </Button>
                        ))}
                    </div>
                </div>
            ))}
        </div>
    );
};
