import { useStore } from "@nanostores/react";
import { useEffect, useRef, useState } from "react";
import { toast } from "react-toastify";

import {
    Drawer,
    DrawerContent,
    DrawerHeader,
    DrawerTitle,
    DrawerTrigger,
} from "@/components/ui/drawer";
import { type LocaleChoice, localeChoice, setLocaleChoice, t } from "@/i18n";
import {
    additionalMapGeoLocations,
    allowGooglePlusCodes,
    alwaysUsePastebin,
    animateMapMovements,
    autoSave,
    autoZoom,
    baseTileLayer,
    customInitPreference,
    customPresets,
    customStations,
    defaultCustomQuestions,
    defaultUnit,
    disabledStations,
    displayHidingZonesOptions,
    followMe,
    hiderMode,
    hidingRadius,
    hidingRadiusUnits,
    hidingZone,
    includeDefaultStations,
    leafletMapContext,
    mapGeoJSON,
    mapGeoLocation,
    overpassCustomHost,
    overpassHost,
    pastebinApiKey,
    permanentOverlay,
    planningModeEnabled,
    polyGeoJSON,
    questions,
    save,
    thunderforestApiKey,
    triggerLocalRefresh,
    useCustomStations,
} from "@/lib/context";
import { currentPosition } from "@/lib/game";
import { gameState } from "@/lib/game-core";
import { openTutorialMenu } from "@/lib/tutorial";
import {
    cn,
    compress,
    decompress,
    fetchFromPastebin,
    shareOrFallback,
    uploadToPastebin,
} from "@/lib/utils";
import { keepScreenOn } from "@/lib/wake-lock";
import { OVERPASS_HOSTS } from "@/maps/api/constants";
import { questionsSchema } from "@/maps/schema";

import { GameButton } from "./GameDialog";
import { LatitudeLongitude } from "./LatLngPicker";
import { OfflineMapSettings } from "./OfflineMapSettings";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import { Select } from "./ui/select";
import { Separator } from "./ui/separator";
import {
    SidebarMenu,
    SidebarMenuButton,
    SidebarMenuItem,
} from "./ui/sidebar-l";
import { UnitSelect } from "./UnitSelect";

const HIDING_ZONE_URL_PARAM = "hz";
const HIDING_ZONE_COMPRESSED_URL_PARAM = "hzc";
const PASTEBIN_URL_PARAM = "pb";
const FETCH_URL_PARAM = "url";

export const OptionDrawers = ({ className }: { className?: string }) => {
    useStore(triggerLocalRefresh);
    const $defaultCustomQuestions = useStore(defaultCustomQuestions);
    const $allowGooglePlusCodes = useStore(allowGooglePlusCodes);
    const $defaultUnit = useStore(defaultUnit);
    const $animateMapMovements = useStore(animateMapMovements);
    const $autoZoom = useStore(autoZoom);
    const $hiderMode = useStore(hiderMode);
    const $autoSave = useStore(autoSave);
    const $hidingZone = useStore(hidingZone);
    const $planningMode = useStore(planningModeEnabled);
    const $baseTileLayer = useStore(baseTileLayer);
    const $thunderforestApiKey = useStore(thunderforestApiKey);
    const $pastebinApiKey = useStore(pastebinApiKey);
    const $alwaysUsePastebin = useStore(alwaysUsePastebin);
    const $followMe = useStore(followMe);
    const $keepScreenOn = useStore(keepScreenOn);
    const $customInitPref = useStore(customInitPreference);
    const $overpassHost = useStore(overpassHost);
    const $overpassCustomHost = useStore(overpassCustomHost);
    const lastDefaultUnit = useRef($defaultUnit);
    const hasSyncedInitialUnit = useRef(false);
    const [isOptionsOpen, setOptionsOpen] = useState(false);
    const fileInputRef = useRef<HTMLInputElement>(null);

    useEffect(() => {
        const currentDefault = $defaultUnit;

        // In een spel bepaalt het spel de straal en de eenheid (bijv. 500 m);
        // de standaardeenheid van deze telefoon mag die niet overschrijven,
        // anders wordt 500 m ineens 500 mijl.
        const game = gameState.get();
        if (game?.status === "playing" && game.rules?.hidingZone) {
            lastDefaultUnit.current = currentDefault;
            hasSyncedInitialUnit.current = true;
            return;
        }

        if (!hasSyncedInitialUnit.current) {
            hasSyncedInitialUnit.current = true;
            if (hidingRadiusUnits.get() !== currentDefault) {
                hidingRadiusUnits.set(currentDefault);
            }
        } else if (lastDefaultUnit.current !== currentDefault) {
            hidingRadiusUnits.set(currentDefault);
        }

        lastDefaultUnit.current = currentDefault;
    }, [$defaultUnit]);

    useEffect(() => {
        const params = new URL(window.location.toString()).searchParams;
        const hidingZoneOld = params.get(HIDING_ZONE_URL_PARAM);
        const hidingZoneCompressed = params.get(
            HIDING_ZONE_COMPRESSED_URL_PARAM,
        );
        const pastebinId = params.get(PASTEBIN_URL_PARAM);
        const fetchUrl = params.get(FETCH_URL_PARAM);

        if (hidingZoneOld !== null) {
            // Legacy base64 encoding
            try {
                loadHidingZone(atob(hidingZoneOld));
                // Remove hiding zone parameter after initial load
                window.history.replaceState({}, "", window.location.pathname);
            } catch (e) {
                toast.error(t("Invalid hiding zone settings: {0}", { 0: e }));
            }
        } else if (hidingZoneCompressed !== null) {
            // Modern compressed format
            decompress(hidingZoneCompressed).then((data) => {
                try {
                    loadHidingZone(data);
                    // Remove hiding zone parameter after initial load
                    window.history.replaceState(
                        {},
                        "",
                        window.location.pathname,
                    );
                } catch (e) {
                    toast.error(
                        t("Invalid hiding zone settings: {0}", { 0: e }),
                    );
                }
            });
        } else if (pastebinId !== null) {
            fetchFromPastebin(pastebinId)
                .then((data) => {
                    try {
                        loadHidingZone(data);
                        // Remove pb parameter after initial load
                        window.history.replaceState(
                            {},
                            "",
                            window.location.pathname,
                        );
                        toast.success(
                            t("Successfully loaded data from Pastebin link!"),
                        );
                    } catch (e) {
                        toast.error(
                            t("Invalid data from Pastebin: {0}", { 0: e }),
                        );
                    }
                })
                .catch((error) => {
                    console.error("Failed to fetch from Pastebin:", error);
                    toast.error(
                        t("Failed to load from Pastebin: {0}", {
                            0: error.message,
                        }),
                    );
                });
        } else if (fetchUrl !== null) {
            fetch(fetchUrl)
                .then((response) => {
                    if (!response.ok)
                        throw `${response.status} ${response.statusText}`;
                    return response.text();
                })
                .then((data) => {
                    try {
                        loadHidingZone(data);
                        // Remove url parameter after initial load
                        window.history.replaceState(
                            {},
                            "",
                            window.location.pathname,
                        );
                        toast.success(
                            t("Successfully loaded data from {0}", {
                                0: fetchUrl,
                            }),
                        );
                    } catch (e) {
                        toast.error(
                            t("Invalid data from {0}: {1}", {
                                0: fetchUrl,
                                1: e,
                            }),
                        );
                    }
                })
                .catch((error) => {
                    console.error(`Failed to fetch from ${fetchUrl}:`, error);
                    toast.error(
                        t("Failed to load from {0}: {1}", {
                            0: fetchUrl,
                            1: error.message,
                        }),
                    );
                });
        }
    }, []);

    const loadHidingZone = (hidingZone: string) => {
        try {
            const geojson = JSON.parse(hidingZone);

            if (
                geojson.properties &&
                geojson.properties.isHidingZone === true
            ) {
                questions.set(
                    questionsSchema.parse(geojson.properties.questions ?? []),
                );
                mapGeoLocation.set(geojson);
                mapGeoJSON.set(null);
                polyGeoJSON.set(null);

                if (geojson.alternateLocations) {
                    additionalMapGeoLocations.set(geojson.alternateLocations);
                } else {
                    additionalMapGeoLocations.set([]);
                }
            } else {
                if (geojson.questions) {
                    questions.set(questionsSchema.parse(geojson.questions));
                    delete geojson.questions;

                    mapGeoJSON.set(geojson);
                    polyGeoJSON.set(geojson);
                } else {
                    questions.set([]);
                    mapGeoJSON.set(geojson);
                    polyGeoJSON.set(geojson);
                }
            }

            const incomingPresets =
                geojson.presets ?? geojson.properties?.presets;
            if (incomingPresets && Array.isArray(incomingPresets)) {
                try {
                    const normalized = (incomingPresets as any[])
                        .filter((p) => p && p.data)
                        .map((p) => {
                            return {
                                id:
                                    p.id ??
                                    (typeof crypto !== "undefined" &&
                                    typeof (crypto as any).randomUUID ===
                                        "function"
                                        ? (crypto as any).randomUUID()
                                        : String(Date.now()) + Math.random()),
                                name: p.name ?? "Imported preset",
                                type: p.type ?? "custom",
                                data: p.data,
                                createdAt:
                                    p.createdAt ?? new Date().toISOString(),
                            };
                        });
                    if (normalized.length > 0) {
                        customPresets.set(normalized);
                        toast.info(
                            t("Imported {0} preset(s)", {
                                0: normalized.length,
                            }),
                        );
                    }
                } catch (err) {
                    console.warn("Failed to import presets", err);
                }
            }

            if (
                geojson.disabledStations !== null &&
                geojson.disabledStations.constructor === Array
            ) {
                disabledStations.set(geojson.disabledStations);
            }

            if (geojson.hidingRadius !== null) {
                hidingRadius.set(geojson.hidingRadius);
            }

            if (geojson.zoneOptions) {
                displayHidingZonesOptions.set(geojson.zoneOptions ?? []);
            }

            if (typeof geojson.useCustomStations === "boolean") {
                useCustomStations.set(geojson.useCustomStations);
            }

            if (
                geojson.customStations &&
                geojson.customStations.constructor === Array
            ) {
                customStations.set(geojson.customStations);
            }

            if (typeof geojson.includeDefaultStations === "boolean") {
                includeDefaultStations.set(geojson.includeDefaultStations);
            }

            if (geojson.permanentOverlay) {
                permanentOverlay.set(geojson.permanentOverlay);
            } else {
                permanentOverlay.set(null);
            }

            toast.success(t("Hiding zone loaded successfully"), {
                autoClose: 2000,
            });
        } catch (e) {
            toast.error(t("Invalid hiding zone settings: {0}", { 0: e }));
        }
    };

    const saveToFile = () => {
        try {
            const data = JSON.stringify($hidingZone, null, 2);
            const blob = new Blob([data], { type: "application/json" });
            const url = URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = url;
            const timestamp = new Date()
                .toISOString()
                .replace(/[:.]/g, "-")
                .slice(0, 19);
            a.download = `jetlag-hiding-zone-${timestamp}.json`;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
            toast.success(t("Hiding zone saved to file"), { autoClose: 2000 });
        } catch (e) {
            console.error("Failed to save file:", e);
            toast.error(t("Failed to save file: {0}", { 0: e }));
        }
    };

    const loadFromFile = (file: File) => {
        const reader = new FileReader();
        reader.onload = (event) => {
            const result = event.target?.result;
            if (typeof result === "string") {
                loadHidingZone(result);
            } else {
                toast.error(t("Failed to read file"));
            }
        };
        reader.onerror = () => {
            toast.error(t("Failed to read file"));
        };
        reader.readAsText(file);
    };

    return (
        <div
            className={cn(
                "flex justify-end gap-2 max-[412px]:!mb-4 max-[640px]:overflow-x-auto max-[640px]:w-[85vw] max-[640px]:justify-start max-[640px]:[&>button]:flex-shrink-0 max-[640px]:[&>div]:flex-shrink-0 max-[640px]:pb-1",
                className,
            )}
        >
            <input
                ref={fileInputRef}
                type="file"
                accept="application/json,.json"
                className="hidden"
                onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) loadFromFile(file);
                    e.target.value = "";
                }}
            />
            <GameButton />
            <Button
                className="shadow-md"
                onClick={saveToFile}
                title={t("Download current hiding zone as a JSON file")}
            >
                {t("Save File")}
            </Button>
            <Button
                className="shadow-md"
                onClick={() => fileInputRef.current?.click()}
                title={t("Load a hiding zone from a JSON file")}
            >
                {t("Load File")}
            </Button>
            <Button
                className="shadow-md"
                onClick={async () => {
                    const hidingZoneString = JSON.stringify($hidingZone);
                    let compressedData;
                    try {
                        compressedData = await compress(hidingZoneString);
                    } catch (error) {
                        console.error("Compression failed:", error);
                        toast.error(t("Failed to prepare data for sharing"));
                        return;
                    }

                    const baseUrl = `${window.location.protocol}//${window.location.host}${window.location.pathname}`;
                    let shareUrl = `${baseUrl}?${HIDING_ZONE_COMPRESSED_URL_PARAM}=${compressedData}`;

                    if ($alwaysUsePastebin || shareUrl.length > 2000) {
                        if ($pastebinApiKey) {
                            try {
                                toast.info(
                                    t("Data is being shared via Pastebin..."),
                                );
                                const pastebinUrl = await uploadToPastebin(
                                    $pastebinApiKey,
                                    hidingZoneString,
                                );
                                const pasteId = pastebinUrl.substring(
                                    pastebinUrl.lastIndexOf("/") + 1,
                                );
                                shareUrl = `${baseUrl}?${PASTEBIN_URL_PARAM}=${pasteId}`;
                                toast.success(
                                    t(
                                        "Successfully uploaded to Pastebin! URL is ready to be shared.",
                                    ),
                                );
                            } catch (error) {
                                console.error("Pastebin upload failed:", error);
                                toast.warning(
                                    t(
                                        "Pastebin upload failed, falling back to file download.",
                                    ),
                                );
                                saveToFile();
                                return;
                            }
                        } else {
                            toast.info(
                                t(
                                    "Data is too large for a URL — saving to file instead.",
                                ),
                            );
                            saveToFile();
                            return;
                        }
                    }

                    // Show platform native share sheet if possible
                    await shareOrFallback(shareUrl).then((result) => {
                        console.log(`result ${result}`);
                        if (result === false) {
                            return toast.error(
                                t(
                                    "Clipboard not supported. Try manually copying/pasting: {0}",
                                    { 0: shareUrl },
                                ),
                                { className: "p-0 w-[1000px]" },
                            );
                        }

                        if (result === "clipboard") {
                            toast.success(
                                t("Hiding zone URL copied to clipboard"),
                                {
                                    autoClose: 2000,
                                },
                            );
                        }
                    });
                }}
                data-tutorial-id="share-questions-button"
            >
                {t("Share")}
            </Button>
            <Button
                className="w-24 shadow-md"
                data-tutorial-id="tutorial-button"
                onClick={openTutorialMenu}
            >
                {t("Tutorial")}
            </Button>
            <Drawer open={isOptionsOpen} onOpenChange={setOptionsOpen}>
                <DrawerTrigger className="w-24" asChild>
                    <Button
                        className="w-24 shadow-md"
                        data-tutorial-id="option-questions-button"
                    >
                        {t("Options")}
                    </Button>
                </DrawerTrigger>
                <DrawerContent>
                    <div className="flex flex-col items-center gap-4 mb-4">
                        <DrawerHeader>
                            <DrawerTitle className="text-4xl font-semibold font-poppins">
                                {t("Options")}
                            </DrawerTitle>
                        </DrawerHeader>
                        <div className="overflow-y-scroll max-h-[40vh] flex flex-col items-center gap-4 max-w-[1000px] px-12">
                            <div className="flex flex-row max-[330px]:flex-col gap-4">
                                <Button
                                    onClick={() => {
                                        if (!navigator || !navigator.clipboard)
                                            return toast.error(
                                                t("Clipboard not supported"),
                                            );
                                        navigator.clipboard.writeText(
                                            JSON.stringify($hidingZone),
                                        );
                                        toast.success(
                                            t(
                                                "Hiding zone copied successfully",
                                            ),
                                            {
                                                autoClose: 2000,
                                            },
                                        );
                                    }}
                                >
                                    {t("Copy Hiding Zone")}
                                </Button>
                                <Button
                                    onClick={() => {
                                        if (!navigator || !navigator.clipboard)
                                            return toast.error(
                                                t("Clipboard not supported"),
                                            );
                                        navigator.clipboard
                                            .readText()
                                            .then(loadHidingZone);
                                    }}
                                >
                                    {t("Paste Hiding Zone")}
                                </Button>
                            </div>
                            <Separator className="bg-slate-300 w-[280px]" />
                            <Label>{t("Language")}</Label>
                            <select
                                className="h-10 rounded-md border border-input bg-background px-2 text-sm"
                                value={localeChoice()}
                                onChange={(e) =>
                                    setLocaleChoice(
                                        e.target.value as LocaleChoice,
                                    )
                                }
                            >
                                <option value="auto">
                                    {t("Automatic (phone setting)")}
                                </option>
                                <option value="nl">Nederlands</option>
                                <option value="en">English</option>
                            </select>
                            <Separator className="bg-slate-300 w-[280px]" />
                            <Label>{t("Default Unit")}</Label>
                            <UnitSelect
                                unit={$defaultUnit}
                                onChange={defaultUnit.set}
                            />
                            <Separator className="bg-slate-300 w-[280px]" />
                            <Label>{t("New Custom Question Defaults")}</Label>
                            <Select
                                trigger={t("New custom default")}
                                options={{
                                    ask: "Ask each time",
                                    blank: "Start blank",
                                    prefill: "Copy from current",
                                }}
                                value={$customInitPref}
                                onValueChange={(v) =>
                                    customInitPreference.set(v as any)
                                }
                            />
                            <Separator className="bg-slate-300 w-[280px]" />
                            <Label>{t("Base map style")}</Label>
                            <Select
                                trigger={t("Base map style")}
                                options={{
                                    voyager: "CARTO Voyager",
                                    light: "CARTO Light",
                                    dark: "CARTO Dark",
                                    transport: "Thunderforest Transport",
                                    neighbourhood:
                                        "Thunderforest Neighbourhood",
                                    osmcarto: "OpenStreetMap Carto",
                                    offline: t("Own map (offline)"),
                                }}
                                value={$baseTileLayer}
                                onValueChange={(v) =>
                                    baseTileLayer.set(v as any)
                                }
                            />
                            <OfflineMapSettings />
                            <div className="flex flex-col items-center gap-2">
                                <Label>{t("Thunderforest API Key")}</Label>
                                <Input
                                    type="text"
                                    value={$thunderforestApiKey}
                                    id="thunderforestApiKey"
                                    onChange={(e) =>
                                        thunderforestApiKey.set(e.target.value)
                                    }
                                    placeholder={t(
                                        "Enter your Thunderforest API key",
                                    )}
                                />
                                <p className="text-xs text-gray-500">
                                    {t(
                                        "Needed for Thunderforest map styles. Create a key",
                                    )}{" "}
                                    <a
                                        href="https://manage.thunderforest.com/users/sign_up?price=hobby-project-usd"
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="text-blue-500 cursor-pointer"
                                    >
                                        {t("here.")}
                                    </a>{" "}
                                    {t("Don't worry, it's free.")}
                                </p>
                            </div>
                            <Separator className="bg-slate-300 w-[280px]" />
                            <div className="flex flex-col items-center gap-2">
                                <Label>{t("Pastebin API Key")}</Label>
                                <Input
                                    type="text"
                                    value={$pastebinApiKey}
                                    id="pastebinApiKey"
                                    onChange={(e) =>
                                        pastebinApiKey.set(e.target.value)
                                    }
                                    placeholder={t(
                                        "Enter your Pastebin API key",
                                    )}
                                />
                                <p className="text-xs text-gray-500">
                                    {t(
                                        "Optional. If set, large game data will be shared via Pastebin URL; otherwise it falls back to a JSON file download. Create a key",
                                    )}{" "}
                                    <a
                                        href="https://pastebin.com/doc_api"
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="text-blue-500 cursor-pointer"
                                    >
                                        here
                                    </a>
                                    .
                                </p>
                            </div>
                            <Separator className="bg-slate-300 w-[280px]" />
                            <Label>{t("Overpass API Host")}</Label>
                            <Select
                                trigger={t("Overpass API host")}
                                options={{
                                    ...Object.fromEntries(
                                        Object.entries(OVERPASS_HOSTS).map(
                                            ([label, url]) => [url, label],
                                        ),
                                    ),
                                    custom: "Custom URL",
                                }}
                                value={$overpassHost}
                                onValueChange={(v) =>
                                    overpassHost.set(v as any)
                                }
                            />
                            {$overpassHost === "custom" && (
                                <div className="flex flex-col items-center gap-2 w-full">
                                    <Input
                                        type="text"
                                        value={$overpassCustomHost}
                                        onChange={(e) =>
                                            overpassCustomHost.set(
                                                e.target.value,
                                            )
                                        }
                                        placeholder="https://your-overpass-instance/api/interpreter"
                                    />
                                </div>
                            )}
                            <p className="text-xs text-gray-500 text-center">
                                {$overpassHost === "custom"
                                    ? t(
                                          "The other hosts will be used as fallbacks if this one fails.",
                                      )
                                    : t(
                                          "The remaining hosts will be tried as fallbacks if the selected one fails.",
                                      )}
                            </p>
                            <Separator className="bg-slate-300 w-[280px]" />
                            <Label>{t("Permanent Map Overlay")}</Label>
                            <div className="flex flex-row max-[330px]:flex-col gap-4">
                                <Button
                                    onClick={() => permanentOverlay.set(null)}
                                >
                                    {t("Remove")}
                                </Button>
                                <Button
                                    onClick={async () => {
                                        if (!navigator || !navigator.clipboard)
                                            return toast.error(
                                                t("Clipboard not supported"),
                                            );

                                        try {
                                            const clipboard =
                                                await navigator.clipboard.readText();
                                            const geojson =
                                                JSON.parse(clipboard);
                                            permanentOverlay.set(geojson);
                                        } catch (e) {
                                            toast.error(
                                                t(
                                                    "Invalid GeoJSON overlay: {0}",
                                                    { 0: e },
                                                ),
                                            );
                                        }
                                    }}
                                >
                                    {t("Paste GeoJSON")}
                                </Button>
                            </div>
                            <Separator className="bg-slate-300 w-[280px]" />
                            <div className="flex flex-row items-center gap-2">
                                <label className="text-2xl font-semibold font-poppins">
                                    {t("Animate map movements?")}
                                </label>
                                <Checkbox
                                    checked={$animateMapMovements}
                                    onCheckedChange={() => {
                                        animateMapMovements.set(
                                            !$animateMapMovements,
                                        );
                                    }}
                                />
                            </div>
                            <div className="flex flex-row items-center gap-2">
                                <label className="text-2xl font-semibold font-poppins">
                                    {t("Force Pastebin for sharing?")}
                                </label>
                                <Checkbox
                                    checked={$alwaysUsePastebin}
                                    onCheckedChange={() =>
                                        alwaysUsePastebin.set(
                                            !$alwaysUsePastebin,
                                        )
                                    }
                                />
                            </div>
                            <div className="flex flex-row items-center gap-2">
                                <label className="text-2xl font-semibold font-poppins">
                                    {t("Enable planning mode?")}
                                </label>
                                <Checkbox
                                    checked={$planningMode}
                                    onCheckedChange={() => {
                                        if ($planningMode === true) {
                                            const map = leafletMapContext.get();

                                            if (map) {
                                                map.eachLayer((layer: any) => {
                                                    if (
                                                        layer.questionKey ||
                                                        layer.questionKey === 0
                                                    ) {
                                                        map.removeLayer(layer);
                                                    }
                                                });
                                            }
                                        } else {
                                            questions.set([...questions.get()]); // I think that this should always be auto-saved
                                        }

                                        planningModeEnabled.set(!$planningMode);
                                    }}
                                />
                            </div>
                            <div className="flex flex-row items-center gap-2">
                                <label className="text-2xl font-semibold font-poppins">
                                    {t("Auto save?")}
                                </label>
                                <Checkbox
                                    checked={$autoSave}
                                    onCheckedChange={() =>
                                        autoSave.set(!$autoSave)
                                    }
                                />
                            </div>
                            <div className="flex flex-row items-center gap-2">
                                <label className="text-2xl font-semibold font-poppins">
                                    {t("Auto zoom?")}
                                </label>
                                <Checkbox
                                    checked={$autoZoom}
                                    onCheckedChange={() =>
                                        autoZoom.set(!$autoZoom)
                                    }
                                />
                            </div>
                            <div className="flex flex-row items-center gap-2">
                                <label className="text-2xl font-semibold font-poppins">
                                    {t("Follow Me (GPS)?")}
                                </label>
                                <Checkbox
                                    checked={$followMe}
                                    onCheckedChange={() =>
                                        followMe.set(!$followMe)
                                    }
                                />
                            </div>
                            <div className="flex flex-row items-center gap-2">
                                <label className="text-2xl font-semibold font-poppins">
                                    {t("Keep screen on during a game?")}
                                </label>
                                <Checkbox
                                    checked={$keepScreenOn}
                                    onCheckedChange={() =>
                                        keepScreenOn.set(!$keepScreenOn)
                                    }
                                />
                            </div>
                            <div className="flex flex-row items-center gap-2">
                                <label className="text-2xl font-semibold font-poppins">
                                    {t("Default to custom questions?")}
                                </label>
                                <Checkbox
                                    checked={$defaultCustomQuestions}
                                    onCheckedChange={() =>
                                        defaultCustomQuestions.set(
                                            !$defaultCustomQuestions,
                                        )
                                    }
                                />
                            </div>
                            <div className="flex flex-row items-center gap-2">
                                <label className="text-2xl font-semibold font-poppins">
                                    {t("Allow Google Plus codes?")}
                                </label>
                                <Checkbox
                                    checked={$allowGooglePlusCodes}
                                    onCheckedChange={() =>
                                        allowGooglePlusCodes.set(
                                            !$allowGooglePlusCodes,
                                        )
                                    }
                                />
                            </div>
                            <div className="flex flex-row items-center gap-2">
                                <label className="text-2xl font-semibold font-poppins">
                                    {t("Hider mode?")}
                                </label>
                                <Checkbox
                                    checked={!!$hiderMode}
                                    onCheckedChange={() => {
                                        if ($hiderMode === false) {
                                            const $leafletMapContext =
                                                leafletMapContext.get();

                                            // Eerst het midden van de kaart, dan meteen
                                            // de echte GPS-locatie als die er is.
                                            const center =
                                                $leafletMapContext?.getCenter();
                                            hiderMode.set({
                                                latitude: center?.lat ?? 0,
                                                longitude: center?.lng ?? 0,
                                            });
                                            currentPosition().then(
                                                (position) => {
                                                    if (
                                                        position &&
                                                        hiderMode.get() !==
                                                            false
                                                    ) {
                                                        hiderMode.set({
                                                            latitude:
                                                                position.latitude,
                                                            longitude:
                                                                position.longitude,
                                                        });
                                                    }
                                                },
                                            );
                                        } else {
                                            hiderMode.set(false);
                                        }
                                    }}
                                />
                            </div>
                            {$hiderMode !== false && (
                                <SidebarMenu>
                                    <LatitudeLongitude
                                        latitude={$hiderMode.latitude}
                                        longitude={$hiderMode.longitude}
                                        inlineEdit
                                        onChange={(latitude, longitude) => {
                                            $hiderMode.latitude =
                                                latitude ?? $hiderMode.latitude;
                                            $hiderMode.longitude =
                                                longitude ??
                                                $hiderMode.longitude;

                                            if ($autoSave) {
                                                hiderMode.set({
                                                    ...$hiderMode,
                                                });
                                            } else {
                                                triggerLocalRefresh.set(
                                                    Math.random(),
                                                );
                                            }
                                        }}
                                        label={t("Hider Location")}
                                    />
                                    {!autoSave && (
                                        <SidebarMenuItem>
                                            <SidebarMenuButton
                                                className="bg-blue-600 p-2 rounded-md font-semibold font-poppins transition-shadow duration-500 mt-2"
                                                onClick={save}
                                            >
                                                {t("Save")}
                                            </SidebarMenuButton>
                                        </SidebarMenuItem>
                                    )}
                                </SidebarMenu>
                            )}
                        </div>
                    </div>
                </DrawerContent>
            </Drawer>
        </div>
    );
};
