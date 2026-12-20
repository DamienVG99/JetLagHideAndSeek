// Weer-vragen (Expert mode): de zoekers kiezen waarover, de verstoppers
// antwoorden "hoger" of "lager" dan de zoekers. Bij gelijke waarden kiest de
// verstopper zelf.
import { useStore } from "@nanostores/react";
import * as turf from "@turf/turf";
import { useEffect, useState } from "react";
import { toast } from "react-toastify";

import { Button } from "@/components/ui/button";
import { t } from "@/i18n";
import { mapGeoJSON } from "@/lib/context";
import { currentPosition, sendAction } from "@/lib/game";
import { gameState, serverNow } from "@/lib/game-core";
import type { GameState } from "@/lib/game-types";
import { cn } from "@/lib/utils";
import {
    fetchWeather,
    fetchWeatherGrid,
    formatWeatherValue,
    type WeatherMetricId,
    type WeatherValues,
} from "@/lib/weather";
import { weatherPreview } from "@/lib/weather-preview";
import { inWeatherZone } from "@/maps/questions/weather";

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
    const preview = async (metric: string) => {
        setBusy(true);
        const [values, grid, here] = await Promise.all([
            weatherHere(),
            weatherSnapshot(metric),
            currentPosition(),
        ]);
        setBusy(false);
        const value = values?.[metric as WeatherMetricId];
        if (!grid || value === undefined) {
            toast.error(t("The weather could not be loaded for a preview."));
            return;
        }
        weatherPreview.set({
            metric,
            grid,
            value,
            at: here ? [here.latitude, here.longitude] : undefined,
            values: values ?? {},
            higher: true,
        });
        onAsked();
    };
    return (
        <div className="flex flex-col gap-2">
            {reason && (
                <p className="text-sm text-muted-foreground">{reason}</p>
            )}
            {metrics.map((metric) => {
                const done = asked.has(`weather:${metric}`);
                return (
                    <div key={metric} className="flex gap-1">
                        <button
                            key={metric}
                            type="button"
                            disabled={!!reason || busy}
                            onClick={async () => {
                                setBusy(true);
                                // Het weer op jullie plek gaat automatisch mee.
                                const [values, grid, here] = await Promise.all([
                                    weatherHere(),
                                    weatherSnapshot(metric),
                                    currentPosition(),
                                ]);
                                const ok = await sendAction({
                                    type: "ask-weather",
                                    metric,
                                    ...(values ? { values } : {}),
                                    ...(grid ? { grid } : {}),
                                    ...(grid && here
                                        ? {
                                              at: [
                                                  here.latitude,
                                                  here.longitude,
                                              ],
                                          }
                                        : {}),
                                });
                                setBusy(false);
                                if (ok === true) onAsked();
                            }}
                            className={cn(
                                "flex-1 rounded-md border px-3 py-2 text-left text-sm disabled:opacity-50",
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
                        <button
                            type="button"
                            disabled={busy}
                            onClick={() => preview(metric)}
                            className="rounded-md border px-3 py-2 text-sm disabled:opacity-50"
                        >
                            {t("Preview")}
                        </button>
                    </div>
                );
            })}
        </div>
    );
};

/** Momentopname van het weer over het speelgebied, voor de kaart. */
const weatherSnapshot = async (metric: string) => {
    const zone = mapGeoJSON.get();
    if (!zone) return null;
    return fetchWeatherGrid(metric as WeatherMetricId, turf.bbox(zone));
};

/** Ligt deze plek (de verstopper) binnen de zone die bij het antwoord hoort? */
const zoneContainsMe = async (
    key: number,
    answer: "higher" | "lower" | undefined,
): Promise<boolean | null> => {
    const asked = gameState.get()?.round?.asked.find((q) => q.key === key);
    const value = asked?.metric
        ? asked.seekerValues?.[asked.metric]
        : undefined;
    const position = await currentPosition();
    if (!asked?.weatherGrid || value === undefined || !answer || !position) {
        return null;
    }
    return inWeatherZone(
        asked.weatherGrid,
        value,
        answer === "higher",
        asked.weatherAt,
        position.latitude,
        position.longitude,
    );
};

/** Het weer op de plek van dit toestel (GPS + Open-Meteo), of null. */
export const weatherHere = async (): Promise<WeatherValues | null> => {
    const position = await currentPosition();
    if (!position) return null;
    try {
        return await fetchWeather(position.latitude, position.longitude);
    } catch {
        return null;
    }
};

/** Verstoppers: is jullie waarde hoger of lager dan die van de zoekers? */
export const WeatherAnswer = ({
    questionKey,
    metric,
    seekerValues,
    close,
}: {
    questionKey: number;
    metric?: string;
    seekerValues?: WeatherValues;
    close: () => void;
}) => {
    const [busy, setBusy] = useState(false);
    const [mine, setMine] = useState<WeatherValues | null | "loading">(
        "loading",
    );
    useEffect(() => {
        let cancelled = false;
        weatherHere().then((values) => !cancelled && setMine(values));
        return () => {
            cancelled = true;
        };
    }, []);
    const theirs = metric
        ? seekerValues?.[metric as keyof WeatherValues]
        : undefined;
    const ours =
        metric && mine && mine !== "loading"
            ? mine[metric as keyof WeatherValues]
            : undefined;
    // Met waarden van beide kanten (en een verschil) weet de app het antwoord.
    const automatic =
        theirs !== undefined && ours !== undefined && theirs !== ours
            ? ours > theirs
                ? "higher"
                : "lower"
            : null;
    const answer = async (value?: "higher" | "lower") => {
        setBusy(true);
        // Past de zone van de momentopname bij jullie plek? Zo niet, dan
        // tekenen we hem niet: een grove schatting mag nooit tegenspreken.
        const zoneOk = await zoneContainsMe(
            questionKey,
            value ?? automatic ?? undefined,
        );
        const ok = await sendAction({
            type: "answer-weather",
            key: questionKey,
            ...(value ? { answer: value } : {}),
            ...(zoneOk === false ? { zoneOk } : {}),
            ...(mine && mine !== "loading" ? { values: mine } : {}),
        });
        setBusy(false);
        if (ok === true) close();
    };
    return (
        <div className="flex flex-col gap-2">
            <p className="text-sm">
                {t("Seekers: {value}. You: {mine}.", {
                    value: formatWeatherValue(metric ?? "", theirs),
                    mine:
                        mine === "loading"
                            ? t("Loading…")
                            : formatWeatherValue(metric ?? "", ours),
                })}
            </p>
            {automatic ? (
                <Button disabled={busy} onClick={() => answer()}>
                    {automatic === "higher"
                        ? t("Send: higher")
                        : t("Send: lower")}
                </Button>
            ) : (
                <>
                    <p className="text-sm">
                        {mine === "loading"
                            ? ""
                            : t(
                                  "No two values to compare (or they are equal): you choose. Is your {metric} higher or lower than the seekers'?",
                                  {
                                      metric: weatherLabel(
                                          metric,
                                      ).toLowerCase(),
                                  },
                              )}
                    </p>
                    <div className="flex gap-2">
                        <Button
                            disabled={busy || mine === "loading"}
                            onClick={() => answer("higher")}
                        >
                            {t("Higher")}
                        </Button>
                        <Button
                            variant="outline"
                            disabled={busy || mine === "loading"}
                            onClick={() => answer("lower")}
                        >
                            {t("Lower")}
                        </Button>
                    </div>
                </>
            )}
        </div>
    );
};

/** Zwevend balkje bij een voorbeeld: hoger/lager bekijken, stellen of sluiten. */
export const WeatherPreviewBar = () => {
    const preview = useStore(weatherPreview);
    const [busy, setBusy] = useState(false);
    if (!preview) return null;
    const { metric, grid, value, at, values, higher } = preview;
    return (
        <div className="flex flex-col gap-2 rounded-md border p-2 text-sm">
            <div>
                {t("Preview: {metric}", { metric: weatherLabel(metric) })}
                {" · "}
                {t("Seekers: {value}", {
                    value: formatWeatherValue(metric, value),
                })}
            </div>
            <div className="flex flex-wrap gap-1">
                <Button
                    size="sm"
                    variant={higher ? "default" : "outline"}
                    onClick={() =>
                        weatherPreview.set({ ...preview, higher: true })
                    }
                >
                    {t("Higher")}
                </Button>
                <Button
                    size="sm"
                    variant={higher ? "outline" : "default"}
                    onClick={() =>
                        weatherPreview.set({ ...preview, higher: false })
                    }
                >
                    {t("Lower")}
                </Button>
                <Button
                    size="sm"
                    disabled={busy}
                    onClick={async () => {
                        setBusy(true);
                        const ok = await sendAction({
                            type: "ask-weather",
                            metric: metric as WeatherMetricId,
                            values,
                            grid,
                            ...(at ? { at } : {}),
                        } as any);
                        setBusy(false);
                        if (ok === true) weatherPreview.set(null);
                    }}
                >
                    {t("Ask this question")}
                </Button>
                <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => weatherPreview.set(null)}
                >
                    {t("Close preview")}
                </Button>
            </div>
        </div>
    );
};
