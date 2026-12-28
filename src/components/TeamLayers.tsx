// Kaartlagen voor het spel: teamgenoten (als posities delen aan staat), voor
// het verstopteam altijd de zoekers, en de tijdlijn van een afgelopen ronde (gestelde vragen en de verstopplek).
import { useStore } from "@nanostores/react";
import * as turf from "@turf/turf";
import * as L from "leaflet";
import { useEffect, useState } from "react";
import { toast } from "react-toastify";

import { Button } from "@/components/ui/button";
import { t } from "@/i18n";
import { leafletMapContext } from "@/lib/context";
import {
    canBeAt,
    gameState,
    hiderLock,
    reachableStops,
    replayRound,
    teamPositions,
} from "@/lib/game";
import { spotBearing, spotPoint } from "@/lib/random-spot";
import { simulatedLocation, stopTestMode, testMode } from "@/lib/test-mode";

export const CATEGORY: Record<string, string> = {
    radius: "Radius",
    thermometer: "Thermometer",
    tentacles: "Tentacles",
    matching: "Matching",
    measuring: "Measuring",
};

export const ANSWER: Record<string, (data: any) => string> = {
    radius: (d) => (d.within ? t("inside") : t("outside")),
    thermometer: (d) => (d.warmer ? t("warmer") : t("colder")),
    matching: (d) => (d.same ? t("same") : t("different")),
    measuring: (d) =>
        d.type === "sea-level"
            ? d.hiderCloser
                ? t("lower")
                : t("higher")
            : d.hiderCloser
              ? t("closer")
              : t("further"),
    tentacles: (d) =>
        d.location ? (d.location.properties?.name ?? t("a place")) : t("none"),
};

const escape = (text: string) =>
    text.replace(
        /[&<>"']/g,
        (c) =>
            ({
                "&": "&amp;",
                "<": "&lt;",
                ">": "&gt;",
                '"': "&quot;",
                "'": "&#39;",
            })[c]!,
    );

const unreachableText = t(
    "You cannot get there in time according to the timetable. Pick a spot near a stop you can reach.",
);

export const TeamLayers = () => {
    const map = useStore(leafletMapContext);
    const positions = useStore(teamPositions);
    const game = useStore(gameState);
    const replay = useStore(replayRound);
    const testing = useStore(testMode);
    const simulated = useStore(simulatedLocation);
    const lock = useStore(hiderLock);
    const reach = useStore(reachableStops);

    // Verstoppen volgens de dienstregeling (testmodus): de haltes die je kunt halen
    useEffect(() => {
        if (!map || !testing || !reach?.stops.length) return;
        const layer = L.layerGroup(
            reach.stops.slice(0, 1500).map((s) =>
                L.circleMarker([s.lat, s.lng], {
                    radius: 4,
                    color: "#16a34a",
                    weight: 1,
                    fillOpacity: 0.6,
                    interactive: false,
                }),
            ),
        ).addTo(map);
        return () => {
            layer.remove();
        };
    }, [map, testing, reach]);

    // Testmodus: gesimuleerde locatie als versleepbare marker
    useEffect(() => {
        if (!map || !testing || !simulated) return;
        const marker = L.marker([simulated.lat, simulated.lng], {
            draggable: true,
            zIndexOffset: 2000,
            icon: L.divIcon({
                className: "",
                html: `<div style="font-size:26px;line-height:26px;text-shadow:0 0 3px #fff">📍</div>`,
                iconSize: [26, 26],
                iconAnchor: [13, 26],
            }),
        })
            .bindTooltip(t("Simulated location (drag)"), {
                direction: "top",
                offset: [0, -26],
            })
            .on("dragend", () => {
                const { lat, lng } = marker.getLatLng();
                if (!canBeAt(lat, lng)) {
                    // Terug naar de vorige plek: daar kom je niet volgens de dienstregeling.
                    marker.setLatLng([simulated.lat, simulated.lng]);
                    toast.warn(unreachableText, { toastId: "unreachable" });
                    return;
                }
                simulatedLocation.set({ lat, lng });
            })
            .addTo(map);
        return () => {
            marker.remove();
        };
    }, [map, testing, simulated]);
    // Verstopgebied rond de vastgezette halte, alleen voor het verstopteam.
    // Puur een herinnering: een losse cirkel zonder vlaggen, dus de kaart-
    // berekeningen (uitsluiting, vragen) zien hem niet.
    const zone = game?.rules?.hidingZone;
    const stop =
        game?.role === "hider" &&
        game.round &&
        game.round.endedAt === null &&
        lock?.code === game.code &&
        lock.round === game.round.number
            ? lock.stop
            : null;
    const zoneMeters = zone
        ? turf.convertLength(zone.radius, zone.unit, "meters")
        : null;
    useEffect(() => {
        if (!map || !stop || !zoneMeters) return;
        const circle = L.circle([stop.lat, stop.lng], {
            radius: zoneMeters,
            color: "#0ea5e9",
            weight: 2,
            dashArray: "6 6",
            fillOpacity: 0.05,
            interactive: false,
        }).addTo(map);
        return () => {
            circle.remove();
        };
    }, [map, stop?.lat, stop?.lng, zoneMeters]);

    // Foto-vraag "willekeurige plek": de geloote plek en kijkrichting op de
    // kaart van de verstopper, tot de foto binnen is.
    const open = game?.round?.asked.find(
        (q) =>
            q.spot &&
            q.answeredAt === null &&
            !q.vetoed &&
            !q.expired &&
            game.role === "hider",
    );
    const spotStop = lock?.stop ?? game?.round?.hiderStop ?? null;
    const spot = open?.spot;
    useEffect(() => {
        if (!map || !spot || !spotStop) return;
        const [lat, lng] = spotPoint(spotStop, spot);
        const layer = L.layerGroup().addTo(map);
        L.polyline(
            [
                [spotStop.lat, spotStop.lng],
                [lat, lng],
            ],
            {
                color: "#9333ea",
                weight: 2,
                dashArray: "4 6",
                interactive: false,
            },
        ).addTo(layer);
        const facing = spotBearing(spot.facing);
        L.marker([lat, lng], {
            icon: L.divIcon({
                className: "",
                iconSize: [36, 36],
                iconAnchor: [18, 18],
                html: `<div style="width:36px;height:36px;display:flex;align-items:center;justify-content:center;transform:rotate(${facing}deg)"><svg width="30" height="30" viewBox="0 0 30 30"><circle cx="15" cy="17" r="5" fill="#9333ea" stroke="#fff" stroke-width="2"/><path d="M15 1 L22 12 L8 12 Z" fill="#9333ea" stroke="#fff" stroke-width="1.5"/></svg></div>`,
            }),
            interactive: false,
        }).addTo(layer);
        return () => {
            layer.remove();
        };
    }, [
        map,
        spotStop?.lat,
        spotStop?.lng,
        spot?.direction,
        spot?.meters,
        spot?.facing,
    ]);

    // Elke halve minuut opnieuw tekenen, zodat de leeftijd van een positie klopt.
    const [tick, setTick] = useState(0);
    useEffect(() => {
        if (!positions.length) return;
        const timer = setInterval(() => setTick((n) => n + 1), 30_000);
        return () => clearInterval(timer);
    }, [positions.length]);

    // Teamgenoten (groen) en zoekers (rood, alleen voor het verstopteam)
    useEffect(() => {
        if (!map) return;
        const layer = L.layerGroup().addTo(map);
        for (const position of positions) {
            const name =
                game?.players.find((p) => p.id === position.playerId)?.name ??
                "?";
            const ageMin = Math.round((Date.now() - position.at) / 60_000);
            const details = [
                position.seeker ? t("seeker") : "",
                ageMin >= 1 ? `${ageMin} min` : "",
            ].filter(Boolean);
            const color = position.seeker ? "#dc2626" : "#16a34a";
            // DOM-marker: labels van canvas-cirkels blijven soms staan.
            L.marker([position.lat, position.lng], {
                icon: L.divIcon({
                    className: "",
                    html: `<div style="width:16px;height:16px;border-radius:9999px;background:${color};border:2px solid #fff;box-shadow:0 0 3px #000"></div>`,
                    iconSize: [16, 16],
                    iconAnchor: [8, 8],
                }),
                keyboard: false,
                // Oude posities doorzichtiger
                opacity: ageMin >= 5 ? 0.6 : 1,
            })
                .bindTooltip(
                    `${escape(name)}${details.length ? ` (${escape(details.join(", "))})` : ""}`,
                    { permanent: true, direction: "top", offset: [0, -8] },
                )
                .addTo(layer);
        }
        return () => {
            layer.remove();
        };
    }, [map, positions, game?.players, tick]);

    // Tijdlijn van een afgelopen ronde
    useEffect(() => {
        if (!map || !replay) return;
        const layer = L.featureGroup().addTo(map);
        const asked = replay.asked ?? [];
        asked.forEach((info, i) => {
            const question: any = (replay.questions ?? []).find(
                (q: any) => q?.key === info.key,
            );
            const d = question?.data;
            if (!d) return;
            const at =
                question.id === "thermometer"
                    ? [d.latB, d.lngB]
                    : [d.lat, d.lng];
            if (typeof at[0] !== "number") return;
            const time = new Date(info.askedAt).toLocaleTimeString([], {
                hour: "2-digit",
                minute: "2-digit",
            });
            const answer = info.vetoed
                ? t("vetoed")
                : info.answeredAt
                  ? (ANSWER[question.id]?.(d) ?? "")
                  : t("no answer");
            L.marker(at as [number, number], {
                icon: L.divIcon({
                    className: "",
                    html: `<div style="background:#1d4ed8;color:#fff;border-radius:9999px;width:24px;height:24px;display:flex;align-items:center;justify-content:center;font-weight:700;border:2px solid #fff">${i + 1}</div>`,
                    iconSize: [24, 24],
                    iconAnchor: [12, 12],
                }),
            })
                .bindTooltip(
                    `${i + 1}. ${escape(CATEGORY[question.id] ?? question.id)} · ${time} · ${escape(answer)}${info.late ? t(" (late)") : ""}`,
                )
                .addTo(layer);
        });
        if (replay.hiderLocation) {
            L.marker([replay.hiderLocation.lat, replay.hiderLocation.lng], {
                icon: L.divIcon({
                    className: "",
                    html: `<div style="font-size:28px;line-height:28px;text-shadow:0 0 3px #000">⭐</div>`,
                    iconSize: [28, 28],
                    iconAnchor: [14, 14],
                }),
            })
                .bindTooltip(t("Hiding spot"), {
                    permanent: true,
                    direction: "top",
                })
                .addTo(layer);
        }
        const bounds = layer.getBounds();
        if (bounds.isValid()) map.fitBounds(bounds.pad(0.3), { maxZoom: 15 });
        return () => {
            layer.remove();
        };
    }, [map, replay]);

    const placeAtCenter = () => {
        if (!map) return;
        const { lat, lng } = map.getCenter();
        if (!canBeAt(lat, lng)) {
            toast.warn(unreachableText, { toastId: "unreachable" });
            return;
        }
        simulatedLocation.set({ lat, lng });
    };
    const testPanel = testing ? (
        <div
            className="flex max-w-xs flex-wrap items-center gap-2 rounded-md border-2 border-dashed border-amber-500 bg-background/95 p-2 text-sm shadow-md"
            data-tutorial-id="test-panel"
        >
            <span className="font-semibold">{t("Test mode")}</span>
            <span className="text-muted-foreground">
                {simulated ? t("Simulated location") : t("Real GPS")}
            </span>
            <Button size="sm" variant="outline" onClick={placeAtCenter}>
                {t("Place at map centre")}
            </Button>
            {simulated && (
                <Button
                    size="sm"
                    variant="outline"
                    onClick={() => simulatedLocation.set(null)}
                >
                    {t("Use real GPS")}
                </Button>
            )}
            <Button size="sm" variant="ghost" onClick={stopTestMode}>
                {t("Turn off")}
            </Button>
        </div>
    ) : null;

    if (!replay) return testPanel;
    return (
        <>
            {testPanel}
            <div className="flex items-center gap-2 rounded-md bg-background/95 p-2 text-sm shadow-md">
                <span>
                    {t("Round {n}: {count} questions", {
                        n: replay.number,
                        count: (replay.asked ?? []).length,
                    })}
                    {replay.hiderLocation ? t(" and the hiding spot (⭐)") : ""}
                </span>
                <Button
                    size="sm"
                    variant="outline"
                    onClick={() => replayRound.set(null)}
                >
                    {t("Close")}
                </Button>
            </div>
        </>
    );
};
