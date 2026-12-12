import * as L from "leaflet";
import { leafletLayer } from "protomaps-leaflet";
import { useEffect } from "react";
import { useMap } from "react-leaflet";
import { toast } from "react-toastify";

import { t } from "@/i18n";
import { openOfflineMap } from "@/lib/offlineMap";

/** Kaartlaag uit het eigen PMTiles-bestand (werkt offline als het bewaard is). */
export const OfflineMapLayer = () => {
    const map = useMap();

    useEffect(() => {
        let layer: L.Layer | null = null;
        let cancelled = false;
        openOfflineMap()
            .then(async (pmtiles) => {
                // Controleer meteen of het bestand leesbaar is.
                await pmtiles.getHeader();
                if (cancelled) return;
                layer = leafletLayer({
                    url: pmtiles,
                    flavor: "light",
                    maxZoom: 20,
                    minZoom: 2,
                    noWrap: true,
                    attribution:
                        '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors; <a href="https://protomaps.com">Protomaps</a>; Powered by Esri and Turf.js',
                }) as unknown as L.Layer;
                layer.addTo(map);
            })
            .catch(() => {
                if (!cancelled) {
                    toast.error(
                        t(
                            "The server has no own map file. Choose another base map style.",
                        ),
                    );
                }
            });
        return () => {
            cancelled = true;
            layer?.remove();
        };
    }, [map]);

    return null;
};
