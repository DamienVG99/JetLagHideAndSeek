// Voertuigen (trein, bus, tram...) op de kaart, als de spelleider in de lobby
// "live" of "volgens dienstregeling" koos. De server levert de posities.
import { useStore } from "@nanostores/react";
import * as L from "leaflet";
import { useEffect } from "react";
import { toast } from "react-toastify";

import { t } from "@/i18n";
import { leafletMapContext } from "@/lib/context";
import { gameSession, gameState, request } from "@/lib/game-core";
import type { Vehicle, VehicleReply } from "@/lib/game-types";
import { ride } from "@/lib/test-mode";

import { Button } from "./ui/button";

/** Onder dit zoomniveau zijn het te veel voertuigen om iets te zien. */
const MIN_ZOOM = 10;
const REFRESH_MS = 10_000;
/** Zo dichtbij (meter) moet je bij een voertuig zijn om in te stappen. */
const BOARD_RADIUS_M = 150;

const distanceM = (a: [number, number], b: [number, number]) =>
    L.latLng(a).distanceTo(L.latLng(b));

/** Huidige locatie (echt of gesimuleerd); null als die niet bekend is. */
const whereAmI = () =>
    new Promise<[number, number] | null>((resolve) => {
        if (typeof navigator === "undefined" || !navigator.geolocation)
            return resolve(null);
        navigator.geolocation.getCurrentPosition(
            (p) => resolve([p.coords.latitude, p.coords.longitude]),
            () => resolve(null),
            { enableHighAccuracy: true, maximumAge: 10_000, timeout: 8000 },
        );
    });

const COLORS = ["#ea580c", "#9333ea", "#2563eb", "#16a34a", "#0891b2"];
const kindName = (kind: number | null) =>
    [t("Tram"), t("Metro"), t("Train"), t("Bus"), t("Ferry")][kind ?? -1] ??
    t("Vehicle");

const ERRORS: Record<NonNullable<VehicleReply["error"]>, () => string> = {
    "live-unconfigured": () =>
        t("Live positions are not set up on this server"),
    "live-failed": () => t("Live positions could not be loaded right now"),
    "no-timetable": () => t("No timetable imported for today (see /admin)"),
};

const labelOf = (v: Vehicle) =>
    [
        v.line ? `${kindName(v.kind)} ${v.line}` : kindName(v.kind),
        v.next
            ? v.atStop
                ? t("at {stop}", { stop: v.next })
                : t("towards {stop}", { stop: v.next })
            : "",
    ]
        .filter(Boolean)
        .join(" · ");

export const VehicleLayer = () => {
    const riding = useStore(ride);
    const map = useStore(leafletMapContext);
    const game = useStore(gameState);
    const session = useStore(gameSession);
    const mode = game?.options?.vehicles ?? "off";
    const code = session?.code;
    const token = session?.token;
    const playing = game?.status === "playing";

    useEffect(() => {
        if (!map || !code || !token || !playing || mode === "off") return;
        const layer = L.layerGroup().addTo(map);
        let stopped = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        let warned = false;

        const draw = (vehicles: Vehicle[]) => {
            layer.clearLayers();
            for (const v of vehicles) {
                const color = v.kind === null ? "#64748b" : COLORS[v.kind];
                const label = labelOf(v);
                L.circleMarker([v.lat, v.lon], {
                    radius: v.kind === 2 ? 6 : 4,
                    color: "#fff",
                    weight: 1.5,
                    fillColor: color,
                    fillOpacity: 0.95,
                })
                    .bindPopup(() => {
                        const box = document.createElement("div");
                        box.className = "flex flex-col gap-1";
                        const text = document.createElement("span");
                        text.textContent = label;
                        const button = document.createElement("button");
                        button.className =
                            "rounded bg-primary px-2 py-1 text-primary-foreground";
                        button.textContent = t("Ride along");
                        button.onclick = async () => {
                            const here = await whereAmI();
                            if (!here) {
                                toast.warn(
                                    t(
                                        "Your location is not known, so you cannot board.",
                                    ),
                                );
                                return;
                            }
                            const away = Math.round(
                                distanceM(here, [v.lat, v.lon]),
                            );
                            if (away > BOARD_RADIUS_M) {
                                toast.warn(
                                    t(
                                        "You are {meters} m from this vehicle. Get within {max} m to ride along.",
                                        { meters: away, max: BOARD_RADIUS_M },
                                    ),
                                );
                                return;
                            }
                            ride.set({
                                id: v.id,
                                label,
                                lat: v.lat,
                                lng: v.lon,
                            });
                            map.closePopup();
                        };
                        box.append(text, button);
                        return box;
                    })
                    .bindTooltip(label, { direction: "top" })
                    .addTo(layer);
            }
        };

        // Meerrijden: de positie volgt het voertuig; is het uit beeld, dan zoeken we rond de laatste plek.
        const follow = async (seen: Vehicle[]) => {
            const current = ride.get();
            if (!current) return;
            let found = seen.find((v) => v.id === current.id);
            if (!found) {
                const d = 0.1;
                const bbox = [
                    current.lat - d,
                    current.lng - d,
                    current.lat + d,
                    current.lng + d,
                ].join(",");
                try {
                    const near: VehicleReply = await request(
                        `/games/${code}/vehicles?bbox=${bbox}`,
                        undefined,
                        token,
                    );
                    found = near.vehicles.find((v) => v.id === current.id);
                } catch {
                    return; // geen verbinding: volgende ronde opnieuw
                }
            }
            if (stopped || ride.get()?.id !== current.id) return;
            if (found) ride.set({ ...current, lat: found.lat, lng: found.lon });
            else {
                ride.set(null);
                toast.info(
                    t("The vehicle you were riding is no longer running."),
                );
            }
        };

        const load = async () => {
            if (stopped) return;
            if (map.getZoom() >= MIN_ZOOM) {
                const b = map.getBounds().pad(0.1);
                const bbox = [
                    b.getSouth(),
                    b.getWest(),
                    b.getNorth(),
                    b.getEast(),
                ]
                    .map((n) => n.toFixed(4))
                    .join(",");
                try {
                    const reply: VehicleReply = await request(
                        `/games/${code}/vehicles?bbox=${bbox}`,
                        undefined,
                        token,
                    );
                    if (stopped) return;
                    draw(reply.vehicles);
                    await follow(reply.vehicles);
                    if (reply.error && !warned) {
                        warned = true;
                        toast.warn(ERRORS[reply.error](), {
                            toastId: "vehicles",
                        });
                    }
                } catch {
                    // geen verbinding: volgende ronde opnieuw
                }
            } else {
                layer.clearLayers();
                await follow([]);
            }
            if (!stopped) timer = setTimeout(load, REFRESH_MS);
        };
        void load();
        // Na verschuiven of zoomen meteen vernieuwen
        const refresh = () => {
            clearTimeout(timer);
            timer = setTimeout(load, 600);
        };
        map.on("moveend", refresh);
        return () => {
            ride.set(null);
            stopped = true;
            clearTimeout(timer);
            map.off("moveend", refresh);
            layer.remove();
        };
    }, [map, code, token, playing, mode]);

    if (!riding) return null;
    return (
        <div className="flex items-center gap-2 rounded bg-white/90 p-2 text-sm shadow">
            <span>
                {t("Riding along: {vehicle}", { vehicle: riding.label })}
            </span>
            <Button size="sm" variant="outline" onClick={() => ride.set(null)}>
                {t("Get off")}
            </Button>
        </div>
    );
};
