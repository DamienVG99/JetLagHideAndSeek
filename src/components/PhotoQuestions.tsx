// Foto-vragen kiezen en stellen: vooraf ingestelde vragen uit rules.json
// (beheerpagina) en, als de regels dat toestaan, een zelf getypte vraag.
// Gebruikt in het vragenmenu en in de spelbalk.
import { useStore } from "@nanostores/react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { t } from "@/i18n";
import { sendAction } from "@/lib/game";
import { gameState, serverNow } from "@/lib/game-core";
import { curseActive, type GameState } from "@/lib/game-types";
import { cn } from "@/lib/utils";

/** Staan foto-vragen in de regels van dit spel? */
export const photoQuestionsEnabled = (game: GameState | null) =>
    !!game?.rules?.categories?.photo;

/**
 * Waarom de zoekers nu geen vraag kunnen stellen (zelfde regels als de
 * server), of null als het kan.
 */
export const cannotAskReason = (game: GameState, now: number) => {
    const round = game.round;
    if (!round || round.endedAt !== null)
        return t("There is no round going on.");
    if (game.role !== "seeker") return t("Only seekers ask questions.");
    if (now < round.hidingEndsAt) {
        return t("You can ask questions once the hiding time is over.");
    }
    if (round.foundClaim) return t("First the 'found' claim must be handled.");
    if (round.pendingKey !== null) {
        return t("A question is still open; wait for the answer.");
    }
    const moves = round.moves ?? [];
    if (moves.length && now < moves[moves.length - 1].endsAt) {
        return t("The hiders are moving: wait until the clock runs out.");
    }
    if (round.banUntil && now < round.banUntil) {
        return t("A question ban is running: you cannot ask questions now.");
    }
    const only = round.curses.find(
        (c) => c.onlyCategories && curseActive(c, now),
    );
    if (only) {
        return t("A curse is active: only certain questions are allowed now.");
    }
    if (round.curses.some((c) => c.blocksQuestions && curseActive(c, now))) {
        return t("A curse is active: you cannot ask questions now.");
    }
    return null;
};

export const PhotoQuestionPicker = ({ onAsked }: { onAsked: () => void }) => {
    const game = useStore(gameState);
    const now = useStore(serverNow);
    const [selected, setSelected] = useState<string | null>(null);
    const [text, setText] = useState("");
    const [busy, setBusy] = useState(false);
    if (!game) return null;
    if (!photoQuestionsEnabled(game)) {
        return (
            <p className="text-sm text-muted-foreground">
                {t(
                    "Photo questions are not in the rules of this game. Add the photo category on the admin page and start a new game.",
                )}
            </p>
        );
    }
    const presets = game.rules?.questionMenu?.photo ?? [];
    const allowCustom = game.rules?.questionMenu?.customPhoto ?? true;
    const asked = new Set(
        game.round?.asked.filter((q) => !q.expired).map((q) => q.subject) ?? [],
    );
    const reason = cannotAskReason(game, now);

    const ask = async (action: { question?: string; text?: string }) => {
        setBusy(true);
        const ok = await sendAction({ type: "ask-photo", ...action });
        setBusy(false);
        if (ok === true) {
            setSelected(null);
            setText("");
            onAsked();
        }
    };

    return (
        <div className="flex flex-col gap-2">
            {reason && (
                <p className="text-sm text-muted-foreground">{reason}</p>
            )}
            {presets.length > 0 && (
                <div className="flex max-h-72 flex-col gap-1 overflow-y-auto">
                    {presets.map((q) => {
                        const done = asked.has(`photo:${q.id}`);
                        return (
                            <button
                                key={q.id}
                                type="button"
                                disabled={!!reason || busy}
                                onClick={() =>
                                    setSelected((s) =>
                                        s === q.id ? null : q.id,
                                    )
                                }
                                className={cn(
                                    "rounded-md border px-3 py-2 text-left text-sm disabled:opacity-50",
                                    selected === q.id &&
                                        "border-primary bg-primary/10",
                                )}
                            >
                                {q.text}
                                {done && (
                                    <span className="text-muted-foreground">
                                        {" · "}
                                        {t("already asked")}
                                    </span>
                                )}
                            </button>
                        );
                    })}
                </div>
            )}
            {presets.length > 0 && (
                <Button
                    disabled={!selected || !!reason || busy}
                    onClick={() => selected && ask({ question: selected })}
                >
                    {t("Ask photo question")}
                </Button>
            )}
            {allowCustom && (
                <div className="flex flex-col gap-2">
                    {presets.length > 0 && (
                        <p className="text-xs text-muted-foreground">
                            {t("Or type your own:")}
                        </p>
                    )}
                    <Input
                        value={text}
                        maxLength={200}
                        disabled={!!reason}
                        placeholder={t("A photo of…")}
                        onChange={(e) => setText(e.target.value)}
                    />
                    <Button
                        variant={presets.length ? "outline" : "default"}
                        disabled={busy || !!reason || !text.trim()}
                        onClick={() => ask({ text })}
                    >
                        {t("Ask")}
                    </Button>
                </div>
            )}
            {!presets.length && !allowCustom && (
                <p className="text-sm text-muted-foreground">
                    {t("There are no photo questions in the rules yet.")}
                </p>
            )}
        </div>
    );
};
