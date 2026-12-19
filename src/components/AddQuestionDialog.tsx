import { useStore } from "@nanostores/react";
import * as turf from "@turf/turf";
import React from "react";
import { toast } from "react-toastify";

import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogTitle,
    DialogTrigger,
} from "@/components/ui/dialog";
import { SidebarMenuButton } from "@/components/ui/sidebar-l";
import { t } from "@/i18n";
import {
    addQuestion,
    defaultCustomQuestions,
    isLoading,
    leafletMapContext,
} from "@/lib/context";
import { questionStart } from "@/lib/game";
import { gameState } from "@/lib/game-core";
import { curseActive } from "@/lib/game-types";
import {
    addPresetQuestion,
    MAP_MENU_CATEGORIES,
    presetLabel,
    presetSubject,
} from "@/lib/question-menu";

import { PhotoQuestionPicker, photoQuestionsEnabled } from "./PhotoQuestions";
import {
    WeatherQuestionPicker,
    weatherQuestionsEnabled,
} from "./WeatherQuestions";

const CATEGORY_TITLE: Record<string, string> = {
    radius: "Radius",
    thermometer: "Thermometer",
    tentacles: "Tentacles",
    matching: "Matching",
    measuring: "Measuring",
};

export const AddQuestionDialog = ({
    children,
}: {
    children: React.ReactNode;
}) => {
    const $isLoading = useStore(isLoading);
    const $game = useStore(gameState);
    const [open, setOpen] = React.useState(false);
    const menu = $game?.status === "playing" ? $game.rules?.questionMenu : null;
    const asked = new Set(
        $game?.round?.asked.filter((q) => !q.expired).map((q) => q.subject) ??
            [],
    );
    // Door curses uitgesloten vragen en uitgezette categorieën: niet te kiezen.
    const excluded = new Set($game?.round?.excludedSubjects ?? []);
    const switchedOff = new Set(
        ($game?.round?.curses ?? [])
            .filter((c) => c.disabledCategory && curseActive(c, Date.now()))
            .map((c) => c.disabledCategory),
    );
    const presetGroups = MAP_MENU_CATEGORIES.map(
        (category) => [category, menu?.[category] ?? []] as const,
    ).filter(([, presets]) => presets.length > 0);
    const showPhoto =
        $game?.status === "playing" &&
        $game.role === "seeker" &&
        photoQuestionsEnabled($game);
    const showWeather =
        $game?.status === "playing" &&
        $game.role === "seeker" &&
        weatherQuestionsEnabled($game);

    const runAddRadius = async () => {
        const map = leafletMapContext.get();
        if (!map) return false;
        const center = (await questionStart()) ?? map.getCenter();
        addQuestion({
            id: "radius",
            data: { lat: center.lat, lng: center.lng },
        });
        return true;
    };

    const runAddThermometer = () => {
        const map = leafletMapContext.get();
        if (!map) return false;
        const center = map.getCenter();
        const destination = turf.destination([center.lng, center.lat], 5, 90, {
            units: "miles",
        });

        addQuestion({
            id: "thermometer",
            data: {
                latA: center.lat,
                lngB: center.lng,
                latB: destination.geometry.coordinates[1],
                lngA: destination.geometry.coordinates[0],
            },
        });

        return true;
    };

    const runAddTentacles = async () => {
        const map = leafletMapContext.get();
        if (!map) return false;
        const center = (await questionStart()) ?? map.getCenter();
        addQuestion({
            id: "tentacles",
            data: defaultCustomQuestions.get()
                ? {
                      lat: center.lat,
                      lng: center.lng,
                      locationType: "custom",
                      places: [],
                  }
                : { lat: center.lat, lng: center.lng },
        });
        return true;
    };

    const runAddMatching = async () => {
        const map = leafletMapContext.get();
        if (!map) return false;
        const center = (await questionStart()) ?? map.getCenter();
        addQuestion({
            id: "matching",
            data: defaultCustomQuestions.get()
                ? { lat: center.lat, lng: center.lng, type: "custom-points" }
                : { lat: center.lat, lng: center.lng },
        });
        return true;
    };

    const runAddMeasuring = async () => {
        const map = leafletMapContext.get();
        if (!map) return false;
        const center = (await questionStart()) ?? map.getCenter();
        addQuestion({
            id: "measuring",
            data: defaultCustomQuestions.get()
                ? { lat: center.lat, lng: center.lng, type: "custom-measure" }
                : { lat: center.lat, lng: center.lng },
        });
        return true;
    };

    const runPasteQuestion = async () => {
        if (!navigator || !navigator.clipboard) {
            toast.error(t("Clipboard API not supported in your browser"));
            return false;
        }

        try {
            await toast.promise(
                navigator.clipboard.readText().then((text) => {
                    const parsed = JSON.parse(text);
                    const question =
                        parsed &&
                        typeof parsed === "object" &&
                        !Array.isArray(parsed)
                            ? { ...parsed, key: Math.random() }
                            : parsed;

                    return addQuestion(question);
                }),
                {
                    pending: t("Reading from clipboard"),
                    success: t("Question added from clipboard!"),
                    error: t("No valid question found in clipboard"),
                },
                { autoClose: 1000 },
            );

            return true;
        } catch {
            return false;
        }
    };

    return (
        <Dialog open={open} onOpenChange={setOpen}>
            <DialogTrigger asChild>{children}</DialogTrigger>
            <DialogContent className="max-h-[90dvh] overflow-y-auto">
                <DialogTitle>{t("Add Question")}</DialogTitle>
                <DialogDescription>
                    {t("Select which question type you would like to add.")}
                </DialogDescription>

                {presetGroups.map(([category, presets]) => (
                    <div key={category} className="flex flex-col gap-1">
                        <div className="text-sm font-semibold">
                            {t(CATEGORY_TITLE[category])}
                        </div>
                        <div className="grid grid-cols-2 gap-1">
                            {presets.map((preset, i) => {
                                const subject = presetSubject(category, preset);
                                const done = !!subject && asked.has(subject);
                                const blocked =
                                    (!!subject && excluded.has(subject)) ||
                                    switchedOff.has(category);
                                return (
                                    <SidebarMenuButton
                                        key={i}
                                        className="h-auto min-h-8 whitespace-normal border"
                                        disabled={$isLoading || blocked}
                                        onClick={() => {
                                            addPresetQuestion(
                                                category,
                                                preset,
                                            ).then(
                                                (ok) => ok && setOpen(false),
                                            );
                                        }}
                                    >
                                        <span
                                            className={done ? "opacity-50" : ""}
                                        >
                                            {presetLabel(category, preset)}
                                            {done && ` · ${t("already asked")}`}
                                            {blocked &&
                                                ` · ${t("not allowed (curse)")}`}
                                        </span>
                                    </SidebarMenuButton>
                                );
                            })}
                        </div>
                    </div>
                ))}

                {showPhoto && (
                    <div className="flex flex-col gap-1">
                        <div className="text-sm font-semibold">
                            {t("Photo")}
                        </div>
                        <PhotoQuestionPicker onAsked={() => setOpen(false)} />
                    </div>
                )}

                {showWeather && (
                    <div className="flex flex-col gap-1">
                        <div className="text-sm font-semibold">
                            {t("Weather")}
                        </div>
                        <WeatherQuestionPicker onAsked={() => setOpen(false)} />
                    </div>
                )}

                {(presetGroups.length > 0 || showPhoto || showWeather) && (
                    <div className="text-sm font-semibold">
                        {t("Other question")}
                    </div>
                )}
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <SidebarMenuButton
                        onClick={() => {
                            runAddRadius().then((ok) => ok && setOpen(false));
                        }}
                        disabled={$isLoading}
                    >
                        {t("Add Radius")}
                    </SidebarMenuButton>
                    <SidebarMenuButton
                        onClick={() => {
                            if (runAddThermometer()) setOpen(false);
                        }}
                        disabled={$isLoading}
                    >
                        {t("Add Thermometer")}
                    </SidebarMenuButton>
                    <SidebarMenuButton
                        onClick={() => {
                            runAddTentacles().then(
                                (ok) => ok && setOpen(false),
                            );
                        }}
                        disabled={$isLoading}
                    >
                        {t("Add Tentacles")}
                    </SidebarMenuButton>
                    <SidebarMenuButton
                        onClick={() => {
                            runAddMatching().then((ok) => ok && setOpen(false));
                        }}
                        disabled={$isLoading}
                    >
                        {t("Add Matching")}
                    </SidebarMenuButton>
                    <SidebarMenuButton
                        onClick={() => {
                            runAddMeasuring().then(
                                (ok) => ok && setOpen(false),
                            );
                        }}
                        disabled={$isLoading}
                    >
                        {t("Add Measuring")}
                    </SidebarMenuButton>
                    <SidebarMenuButton
                        onClick={async () => {
                            const ok = await runPasteQuestion();
                            if (ok) setOpen(false);
                        }}
                        disabled={$isLoading}
                    >
                        {t("Paste Question")}
                    </SidebarMenuButton>
                </div>
            </DialogContent>
        </Dialog>
    );
};
