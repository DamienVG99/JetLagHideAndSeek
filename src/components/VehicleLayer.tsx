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

/** Onder dit zoomniveau zijn het te veel voertuigen om iets te zien. */
const MIN_ZOOM = 10;
const REFRESH_MS = 10_000;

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

export const VehicleLayer = () => {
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
                const label = [
                    v.line ? `${kindName(v.kind)} ${v.line}` : kindName(v.kind),
                    v.next
                        ? v.atStop
                            ? t("at {stop}", { stop: v.next })
                            : t("towards {stop}", { stop: v.next })
                        : "",
                ]
                    .filter(Boolean)
                    .join(" · ");
                L.circleMarker([v.lat, v.lon], {
                    radius: v.kind === 2 ? 6 : 4,
                    color: "#fff",
                    weight: 1.5,
                    fillColor: color,
                    fillOpacity: 0.95,
                })
                    .bindTooltip(label, { direction: "top" })
                    .addTo(layer);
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
                    if (reply.error && !warned) {
                        warned = true;
                        toast.warn(ERRORS[reply.error](), {
                            toastId: "vehicles",
                        });
                    }
                } catch {
                    // geen verbinding: volgende ronde opnieuw
                }
            } else layer.clearLayers();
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
            stopped = true;
            clearTimeout(timer);
            map.off("moveend", refresh);
            layer.remove();
        };
    }, [map, code, token, playing, mode]);

    return null;
};
