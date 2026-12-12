// Zoekers: schakel tussen de actuele kaart en een gesimuleerd punt ("wat als
// de verstopper hier zit?"). Het punt is versleepbaar en blijft op dit
// toestel; de verstopper ziet het nooit (zie src/lib/simulation.ts).
import { useStore } from "@nanostores/react";
import * as L from "leaflet";
import { useEffect } from "react";

import { Button } from "@/components/ui/button";
import { t } from "@/i18n";
import { isLoading, leafletMapContext } from "@/lib/context";
import { gameState } from "@/lib/game-core";
import {
    activeSimulation,
    canSimulate,
    simulatedHider,
    simulationOn,
    simulationReport,
} from "@/lib/simulation";

import { ANSWER, CATEGORY } from "./TeamLayers";

/** Zet het punt in het midden van de kaart. */
const pointToMapCenter = () => {
    const center = leafletMapContext.get()?.getCenter();
    if (center) {
        simulatedHider.set({ latitude: center.lat, longitude: center.lng });
    }
};

export const HiderSimulation = () => {
    const map = useStore(leafletMapContext);
    const game = useStore(gameState);
    const on = useStore(simulationOn);
    const active = useStore(activeSimulation);
    const report = useStore(simulationReport);
    const loading = useStore(isLoading);
    const allowed = canSimulate(game);

    // Het versleepbare punt op de kaart (alleen als de simulatie aan staat).
    useEffect(() => {
        if (!map || !active) return;
        const marker = L.marker([active.latitude, active.longitude], {
            draggable: true,
            autoPan: true,
            icon: L.divIcon({
                className: "",
                html: `<div style="width:30px;height:30px;border-radius:9999px;background:#9333ea;color:#fff;border:3px solid #fff;box-shadow:0 0 4px #000;display:flex;align-items:center;justify-content:center;font-weight:700;font-size:18px">?</div>`,
                iconSize: [30, 30],
                iconAnchor: [15, 15],
            }),
        })
            .bindTooltip(t("Simulated hider"), {
                direction: "top",
                offset: [0, -14],
            })
            .on("dragend", () => {
                const { lat, lng } = marker.getLatLng();
                simulatedHider.set({ latitude: lat, longitude: lng });
            })
            .addTo(map);
        return () => {
            marker.remove();
        };
    }, [map, active]);

    if (!allowed) return null;

    const choose = (simulate: boolean) => {
        if (simulate && !simulatedHider.get()) pointToMapCenter();
        simulationOn.set(simulate);
    };

    let status: React.ReactNode = null;
    if (active) {
        if (!report) {
            status = loading ? t("Calculating…") : null;
        } else if (report.conflicts.length === 0) {
            status =
                report.matches > 0
                    ? t("Fits all {n} answers", { n: report.matches })
                    : t("No answers to compare yet");
        } else {
            status = (
                <div className="flex flex-col gap-1">
                    <span className="font-semibold text-red-500">
                        {t("Does not fit:")}
                    </span>
                    {report.conflicts.map((c) => (
                        <span key={c.key}>
                            {t(
                                "{n}. {category}: answer {actual}, here {simulated}",
                                {
                                    n: c.index,
                                    category: CATEGORY[c.id] ?? c.id,
                                    actual: ANSWER[c.id]?.(c.actual) ?? "?",
                                    simulated:
                                        ANSWER[c.id]?.(c.simulated) ?? "?",
                                },
                            )}
                        </span>
                    ))}
                </div>
            );
        }
    }

    return (
        <div className="flex max-w-xs flex-col gap-2 rounded-md bg-background/95 p-2 text-sm shadow-md">
            <div className="flex gap-1">
                <Button
                    size="sm"
                    variant={on ? "outline" : "default"}
                    onClick={() => choose(false)}
                >
                    {t("Actual map")}
                </Button>
                <Button
                    size="sm"
                    variant={on ? "default" : "outline"}
                    onClick={() => choose(true)}
                >
                    {t("Simulated point")}
                </Button>
            </div>
            {active && (
                <>
                    <span className="text-xs text-muted-foreground">
                        {t(
                            "Drag the purple point to where you think the hider is. Only you can see it.",
                        )}
                    </span>
                    {status && <div>{status}</div>}
                    {report && report.unknown > 0 && (
                        <span className="text-xs text-muted-foreground">
                            {t("{n} answers could not be checked", {
                                n: report.unknown,
                            })}
                        </span>
                    )}
                    <Button
                        size="sm"
                        variant="outline"
                        onClick={pointToMapCenter}
                    >
                        {t("Move point to map center")}
                    </Button>
                </>
            )}
        </div>
    );
};
