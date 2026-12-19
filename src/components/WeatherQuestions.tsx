// Weer-vragen (Expert mode): de zoekers kiezen waarover, de verstoppers
// antwoorden "hoger" of "lager" dan de zoekers. Bij gelijke waarden kiest de
// verstopper zelf.
import { useStore } from "@nanostores/react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { t } from "@/i18n";
import { sendAction } from "@/lib/game";
import { gameState, serverNow } from "@/lib/game-core";
import type { GameState } from "@/lib/game-types";
import { cn } from "@/lib/utils";

import { cannotAskReason } from "./PhotoQuestions";

export const WEATHER_METRICS = [
    "temperature",
    "wind",
    "air-quality",
    "rain-chance",
    "humidity",
] as const;

export const weatherLabel = (metric: string | undefined) => {
    switch (metric) {
        case "temperature":
            return t("Temperature");
        case "wind":
            return t("Wind speed");
        case "air-quality":
            return t("Air quality (AQI)");
        case "rain-chance":
            return t("Chance of rain");
        case "humidity":
            return t("Humidity");
        default:
            return metric ?? "";
    }
};

/** Staan weer-vragen in de regels van dit spel? */
export const weatherQuestionsEnabled = (game: GameState | null) =>
    !!game?.rules?.categories?.weather;

export const WeatherQuestionPicker = ({ onAsked }: { onAsked: () => void }) => {
    const game = useStore(gameState);
    const now = useStore(serverNow);
    const [busy, setBusy] = useState(false);
    if (!game) return null;
    const menu = game.rules?.questionMenu?.weather ?? [];
    const metrics = menu.length
        ? menu.map((q) => q.metric)
        : [...WEATHER_METRICS];
    const asked = new Set(
        game.round?.asked
            .filter((q) => !q.expired && !q.vetoed)
            .map((q) => q.subject) ?? [],
    );
    const reason = cannotAskReason(game, now);
    const noRepeat =
        !!game.rules?.expert && game.rules.expert.noRepeat !== false;
    return (
        <div className="flex flex-col gap-2">
            {reason && (
                <p className="text-sm text-muted-foreground">{reason}</p>
            )}
            {metrics.map((metric) => {
                const done = asked.has(`weather:${metric}`);
                return (
                    <button
                        key={metric}
                        type="button"
                        disabled={!!reason || busy}
                        onClick={async () => {
                            setBusy(true);
                            const ok = await sendAction({
                                type: "ask-weather",
                                metric,
                            });
                            setBusy(false);
                            if (ok === true) onAsked();
                        }}
                        className={cn(
                            "rounded-md border px-3 py-2 text-left text-sm disabled:opacity-50",
                            done && noRepeat && "opacity-60",
                        )}
                    >
                        {weatherLabel(metric)}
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
    );
};

/** Verstoppers: is jullie waarde hoger of lager dan die van de zoekers? */
export const WeatherAnswer = ({
    questionKey,
    metric,
    close,
}: {
    questionKey: number;
    metric?: string;
    close: () => void;
}) => {
    const [busy, setBusy] = useState(false);
    const answer = async (value: "higher" | "lower") => {
        setBusy(true);
        const ok = await sendAction({
            type: "answer-weather",
            key: questionKey,
            answer: value,
        });
        setBusy(false);
        if (ok === true) close();
    };
    return (
        <div className="flex flex-col gap-2">
            <p className="text-sm">
                {t(
                    "Is your {metric} higher or lower than the seekers'? If they are equal, you choose.",
                    { metric: weatherLabel(metric).toLowerCase() },
                )}
            </p>
            <div className="flex gap-2">
                <Button disabled={busy} onClick={() => answer("higher")}>
                    {t("Higher")}
                </Button>
                <Button
                    variant="outline"
                    disabled={busy}
                    onClick={() => answer("lower")}
                >
                    {t("Lower")}
                </Button>
            </div>
        </div>
    );
};
