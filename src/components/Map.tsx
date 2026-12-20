import "leaflet/dist/leaflet.css";
import "leaflet-contextmenu/dist/leaflet.contextmenu.css";
import "leaflet-contextmenu";
// Testmodus vroeg laden (gesimuleerde locatie voor "volg mij").
import "@/lib/test-mode";

import { useStore } from "@nanostores/react";
import * as turf from "@turf/turf";
import * as L from "leaflet";
import { useEffect, useMemo, useRef } from "react";
import { MapContainer, ScaleControl, TileLayer } from "react-leaflet";
import { toast } from "react-toastify";

import { t } from "@/i18n";
import {
    additionalMapGeoLocations,
    addQuestion,
    animateMapMovements,
    autoZoom,
    baseTileLayer,
    followMe,
    hiderMode,
    isLoading,
    leafletMapContext,
    mapGeoJSON,
    mapGeoLocation,
    permanentOverlay,
    planningModeEnabled,
    polyGeoJSON,
    questionFinishedMapData,
    questions,
    thunderforestApiKey,
    triggerLocalRefresh,
} from "@/lib/context";
import {
    gameState,
    vetoedQuestionKeys,
    weatherOnMap,
    withoutVetoed,
} from "@/lib/game-core";
import { whenIdle } from "@/lib/loading";
import {
    activeSimulation,
    simulateQuestions,
    simulationReport,
} from "@/lib/simulation";
import { cn } from "@/lib/utils";
import { weatherPreview } from "@/lib/weather-preview";
import { applyQuestionsToMapGeoData, holedMaskAsync } from "@/maps";
import { hiderifyQuestion } from "@/maps";
import { clearCache, determineMapBoundaries } from "@/maps/api";
import { adjustPerWeather } from "@/maps/questions/weather";

import { DraggableMarkers } from "./DraggableMarkers";
import { LeafletFullScreenButton } from "./LeafletFullScreenButton";
import { MapPrint } from "./MapPrint";
import { OfflineMapLayer } from "./OfflineMapLayer";
import { PolygonDraw } from "./PolygonDraw";

const getTileLayer = (tileLayer: string, thunderforestApiKey: string) => {
    switch (tileLayer) {
        case "light":
            return (
                <TileLayer
                    attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors; &copy; <a href="https://carto.com/attributions">CARTO</a>; Powered by Esri and Turf.js'
                    url="https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png?key=cb1_2hdi_1_0b36dd202687c7d7c2b90861"
                    subdomains="abcd"
                    maxZoom={20} // This technically should be 6, but once the ratelimiting starts this can take over
                    minZoom={2}
                    noWrap
                />
            );

        case "dark":
            return (
                <TileLayer
                    attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors; &copy; <a href="https://carto.com/attributions">CARTO</a>; Powered by Esri and Turf.js'
                    url="https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png?key=cb1_2hdi_1_0b36dd202687c7d7c2b90861"
                    subdomains="abcd"
                    maxZoom={20} // This technically should be 6, but once the ratelimiting starts this can take over
                    minZoom={2}
                    noWrap
                />
            );

        case "transport":
            if (thunderforestApiKey)
                return (
                    <TileLayer
                        url={`https://tile.thunderforest.com/transport/{z}/{x}/{y}.png?apikey=${thunderforestApiKey}`}
                        attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors; &copy; <a href="http://www.thunderforest.com/">Thunderforest</a>; Powered by Esri and Turf.js'
                        maxZoom={22}
                        minZoom={2}
                        noWrap
                    />
                );
            break;

        case "neighbourhood":
            if (thunderforestApiKey)
                return (
                    <TileLayer
                        url={`https://tile.thunderforest.com/neighbourhood/{z}/{x}/{y}.png?apikey=${thunderforestApiKey}`}
                        attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors; &copy; <a href="http://www.thunderforest.com/">Thunderforest</a>; Powered by Esri and Turf.js'
                        maxZoom={22}
                        minZoom={2}
                        noWrap
                    />
                );
            break;

        case "offline":
            return <OfflineMapLayer />;

        case "osmcarto":
            return (
                <TileLayer
                    attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors; Powered by Esri and Turf.js'
                    url="https://tile.openstreetmap.org/{z}/{x}/{y}.png"
                    maxZoom={19}
                    minZoom={2}
                    noWrap
                />
            );
    }

    return (
        <TileLayer
            attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors; &copy; <a href="https://carto.com/attributions">CARTO</a>; Powered by Esri and Turf.js'
            url="https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png?key=cb1_2hdi_1_0b36dd202687c7d7c2b90861"
            subdomains="abcd"
            maxZoom={20} // This technically should be 6, but once the ratelimiting starts this can take over
            minZoom={2}
            noWrap
        />
    );
};

/** Sleutel van het speelgebied: verandert als locatie, extra gebieden of de getekende vorm wijzigen. */
const zoneKey = () =>
    JSON.stringify([
        mapGeoLocation.get(),
        additionalMapGeoLocations.get(),
        polyGeoJSON.get(),
    ]);

export const Map = ({ className }: { className?: string }) => {
    const $additionalMapGeoLocations = useStore(additionalMapGeoLocations);
    const $mapGeoLocation = useStore(mapGeoLocation);
    const $polyGeoJSON = useStore(polyGeoJSON);
    const $questions = useStore(questions);
    const $vetoed = useStore(vetoedQuestionKeys);
    const $game = useStore(gameState);
    // Verandert alleen als er een weer-antwoord bij komt of wegvalt.
    const $weatherPreview = useStore(weatherPreview);
    const weatherKey =
        weatherOnMap($game)
            .map((q) => `${q.key}:${q.higher}`)
            .join(",") +
        ($weatherPreview
            ? `|${$weatherPreview.metric}:${$weatherPreview.higher}`
            : "");
    const $baseTileLayer = useStore(baseTileLayer);
    const $thunderforestApiKey = useStore(thunderforestApiKey);
    const $hiderMode = useStore(hiderMode);
    const $followMe = useStore(followMe);
    const $permanentOverlay = useStore(permanentOverlay);
    const map = useStore(leafletMapContext);

    const followMeMarkerRef = useMemo(
        () => ({ current: null as L.Marker | null }),
        [],
    );
    const geoWatchIdRef = useMemo(
        () => ({ current: null as number | null }),
        [],
    );

    /** Het speelgebied waar `mapGeoJSON` bij hoort. */
    const drawnZone = useRef<string | null>(null);

    const refreshQuestions = async (focus: boolean = false) => {
        if (!map) return;

        // Bezig (andere verversing of de haltes): daarna opnieuw, in plaats
        // van deze update weg te gooien. Lees de store zelf; de waarde uit
        // de render kan in de timer verouderd zijn.
        if (isLoading.get()) {
            whenIdle("map-refresh", () => latestRefresh.current(focus));
            return;
        }

        isLoading.set(true);

        try {
            if ($questions.length === 0) {
                await clearCache();
            }

            // Is het speelgebied veranderd sinds de grenzen berekend zijn
            // (bijv. de spelserver stuurt een nieuwe zone), dan opnieuw
            // berekenen in plaats van de oude grenzen te tekenen.
            const zone = zoneKey();
            let mapGeoData =
                drawnZone.current === zone ? mapGeoJSON.get() : null;

            if (!mapGeoData) {
                const polyGeoData = polyGeoJSON.get();
                if (polyGeoData) {
                    mapGeoData = polyGeoData;
                    mapGeoJSON.set(polyGeoData);
                    drawnZone.current = zone;
                } else {
                    await toast.promise(
                        determineMapBoundaries()
                            .then((x) => {
                                mapGeoData = x;
                            })
                            .catch((error) => console.log(error)),
                        {
                            error: t("Error refreshing map data"),
                        },
                    );
                    // Tijdens het ophalen (zonder cache kan dat lang duren)
                    // kwam er een nieuwe zone binnen: deze grenzen zijn oud.
                    // De verversing voor de nieuwe zone staat al klaar.
                    if (zoneKey() !== zone) return;
                    if (mapGeoData) {
                        mapGeoJSON.set(mapGeoData);
                        drawnZone.current = zone;
                    }
                }
            }

            if ($hiderMode !== false) {
                for (const question of $questions) {
                    // Eén vraag die niet lukt (bijv. Overpass gaf geen
                    // stations) mag de kaart en de haltes niet de rest van
                    // het spel blokkeren.
                    try {
                        await hiderifyQuestion(question);
                    } catch (error) {
                        console.log("Could not work out answer", error);
                    }
                }

                triggerLocalRefresh.set(Math.random()); // Refresh the question sidebar with new information but not this map
            }

            map.eachLayer((layer: any) => {
                if (layer.questionKey || layer.questionKey === 0) {
                    map.removeLayer(layer);
                }
            });

            // Zoekers met een gesimuleerd punt: de kaart alsof de verstopper
            // daar zit. Op een kopie, de echte vragen blijven ongewijzigd.
            let shownQuestions = withoutVetoed($questions);
            const simulated = activeSimulation.get();
            if (simulated && $hiderMode === false) {
                const result = await simulateQuestions(
                    shownQuestions,
                    simulated,
                    gameState.get(),
                );
                shownQuestions = result.questions;
                simulationReport.set(result.report);
            } else {
                simulationReport.set(null);
            }

            mapGeoData = await applyQuestionsToMapGeoData(
                shownQuestions,
                mapGeoData,
                planningModeEnabled.get(),
                (geoJSONObj, question) => {
                    const geoJSONPlane = L.geoJSON(geoJSONObj);
                    // @ts-expect-error This is a check such that only this type of layer is removed
                    geoJSONPlane.questionKey = question.key;
                    geoJSONPlane.addTo(map);
                },
            );

            // Weer-vragen: de zone waar het weer hoger of lager is dan bij de
            // zoekers, volgens de momentopname van het moment van vragen.
            // Zoekers rekenen er niet mee in hider mode (de verstopper weet
            // zelf waar hij zit).
            const draft = weatherPreview.get();
            const shownWeather = draft
                ? [
                      ...weatherOnMap(gameState.get()),
                      {
                          key: -1e9,
                          grid: draft.grid,
                          value: draft.value,
                          at: draft.at,
                          higher: draft.higher,
                      },
                  ]
                : weatherOnMap(gameState.get());
            for (const q of shownWeather) {
                try {
                    const next = await adjustPerWeather(
                        q.grid,
                        q.value,
                        q.higher,
                        q.at,
                        mapGeoData,
                    );
                    if (next) {
                        mapGeoData =
                            next.type === "FeatureCollection"
                                ? next
                                : {
                                      type: "FeatureCollection",
                                      features: [next],
                                  };
                    }
                } catch {
                    // Zonder bruikbare momentopname blijft de kaart zoals hij was.
                }
            }

            mapGeoData = {
                type: "FeatureCollection",
                features: [(await holedMaskAsync(mapGeoData!))!],
            };

            map.eachLayer((layer: any) => {
                if (layer.eliminationGeoJSON) {
                    // Hopefully only geoJSON layers
                    map.removeLayer(layer);
                }
            });

            const g = L.geoJSON(mapGeoData);
            // @ts-expect-error This is a check such that only this type of layer is removed
            g.eliminationGeoJSON = true;
            g.addTo(map);

            questionFinishedMapData.set(mapGeoData);

            if (autoZoom.get() && focus) {
                const bbox = turf.bbox(
                    (await holedMaskAsync(mapGeoData as any)) as any,
                );
                const bounds = [
                    [bbox[1], bbox[0]],
                    [bbox[3], bbox[2]],
                ];

                if (animateMapMovements.get()) {
                    map.flyToBounds(bounds as any);
                } else {
                    map.fitBounds(bounds as any);
                }
            }
        } catch (error) {
            console.log(error);

            if (document.querySelectorAll(".Toastify__toast").length === 0) {
                toast.error(t("No solutions found / error occurred"));
            }
        } finally {
            isLoading.set(false);
        }
    };
    const latestRefresh = useRef(refreshQuestions);
    latestRefresh.current = refreshQuestions;

    const displayMap = useMemo(
        () => (
            <MapContainer
                center={$mapGeoLocation.geometry.coordinates}
                zoom={5}
                // Canvas is much lighter than SVG for large polygons (mobile)
                preferCanvas={true}
                className={cn("w-[500px] h-[500px]", className)}
                ref={leafletMapContext.set}
                // @ts-expect-error Typing doesn't update from react-contextmenu
                contextmenu={true}
                contextmenuWidth={140}
                contextmenuItems={[
                    {
                        text: "Add Radius",
                        callback: (e: any) =>
                            addQuestion({
                                id: "radius",
                                data: {
                                    lat: e.latlng.lat,
                                    lng: e.latlng.lng,
                                },
                            }),
                    },
                    {
                        text: "Add Thermometer",
                        callback: (e: any) => {
                            const destination = turf.destination(
                                [e.latlng.lng, e.latlng.lat],
                                5,
                                90,
                                {
                                    units: "miles",
                                },
                            );

                            addQuestion({
                                id: "thermometer",
                                data: {
                                    latA: e.latlng.lat,
                                    lngA: e.latlng.lng,
                                    latB: destination.geometry.coordinates[1],
                                    lngB: destination.geometry.coordinates[0],
                                },
                            });
                        },
                    },
                    {
                        text: "Add Tentacles",
                        callback: (e: any) => {
                            addQuestion({
                                id: "tentacles",
                                data: {
                                    lat: e.latlng.lat,
                                    lng: e.latlng.lng,
                                },
                            });
                        },
                    },
                    {
                        text: "Add Matching",
                        callback: (e: any) => {
                            addQuestion({
                                id: "matching",
                                data: {
                                    lat: e.latlng.lat,
                                    lng: e.latlng.lng,
                                },
                            });
                        },
                    },
                    {
                        text: "Add Measuring",
                        callback: (e: any) => {
                            addQuestion({
                                id: "measuring",
                                data: {
                                    lat: e.latlng.lat,
                                    lng: e.latlng.lng,
                                },
                            });
                        },
                    },
                    {
                        text: "Exclude Country",
                        callback: (e: any) => {
                            addQuestion({
                                id: "matching",
                                data: {
                                    lat: e.latlng.lat,
                                    lng: e.latlng.lng,
                                    same: false,
                                    cat: {
                                        adminLevel: 2,
                                    },
                                    type: "zone",
                                },
                            });
                        },
                    },
                    {
                        text: "Copy Coordinates",
                        callback: (e: any) => {
                            if (!navigator || !navigator.clipboard) {
                                toast.error(
                                    t(
                                        "Clipboard API not supported in your browser",
                                    ),
                                );
                                return;
                            }

                            const latitude = e.latlng.lat;
                            const longitude = e.latlng.lng;

                            toast.promise(
                                navigator.clipboard.writeText(
                                    `${Math.abs(latitude)}°${latitude > 0 ? "N" : "S"}, ${Math.abs(
                                        longitude,
                                    )}°${longitude > 0 ? "E" : "W"}`,
                                ),
                                {
                                    pending: t("Writing to clipboard..."),
                                    success: t("Coordinates copied!"),
                                    error: t("An error occurred while copying"),
                                },
                                { autoClose: 1000 },
                            );
                        },
                    },
                ]}
            >
                {getTileLayer($baseTileLayer, $thunderforestApiKey)}
                <DraggableMarkers />
                <div className="leaflet-top leaflet-right">
                    <div className="leaflet-control flex-col flex gap-2">
                        <LeafletFullScreenButton />
                    </div>
                </div>
                <PolygonDraw />
                <ScaleControl position="bottomleft" />
                <MapPrint
                    position="topright"
                    sizeModes={["Current", "A4Portrait", "A4Landscape"]}
                    hideControlContainer={false}
                    hideClasses={[
                        "leaflet-full-screen-specific-name",
                        "leaflet-top",
                        "leaflet-control-easyPrint",
                        "leaflet-draw",
                    ]}
                    title={t("Print")}
                />
            </MapContainer>
        ),
        [map, $baseTileLayer, $thunderforestApiKey],
    );

    useEffect(() => {
        if (!map) return;

        // Bundle quick successive changes (dragging a marker, server
        // updates, GPS steps) into one recalculation.
        const timer = setTimeout(() => refreshQuestions(true), 250);
        return () => clearTimeout(timer);
    }, [
        $questions,
        $vetoed,
        weatherKey,
        map,
        $hiderMode,
        $mapGeoLocation,
        $additionalMapGeoLocations,
        $polyGeoJSON,
    ]);

    // Gesimuleerd punt aan/uit of verschoven: opnieuw rekenen, zonder de
    // kaart te verplaatsen.
    const $activeSimulation = useStore(activeSimulation);
    const firstSimulation = useRef(true);
    useEffect(() => {
        if (!map) return;
        if (firstSimulation.current) {
            firstSimulation.current = false;
            return;
        }
        const timer = setTimeout(() => latestRefresh.current(false), 250);
        return () => clearTimeout(timer);
    }, [map, $activeSimulation]);

    useEffect(() => {
        const intervalId = setInterval(async () => {
            if (!map) return;
            let layerCount = 0;
            map.eachLayer((layer: any) => {
                if (layer.eliminationGeoJSON) {
                    // Hopefully only geoJSON layers
                    layerCount++;
                }
            });
            if (layerCount > 1) {
                console.log("Too many layers, refreshing...");
                latestRefresh.current(false);
            }
        }, 1000);

        return () => clearInterval(intervalId);
    }, [map]);

    useEffect(() => {
        const handleFullscreenChange = () => {
            const mainElement: HTMLElement | null =
                document.querySelector("main");

            if (mainElement) {
                if (document.fullscreenElement) {
                    mainElement.classList.add("fullscreen");
                } else {
                    mainElement.classList.remove("fullscreen");
                }
            }
        };

        document.addEventListener("fullscreenchange", handleFullscreenChange);

        return () => {
            document.removeEventListener(
                "fullscreenchange",
                handleFullscreenChange,
            );
        };
    }, []);

    useEffect(() => {
        if (!map) return;
        if (!$followMe) {
            if (followMeMarkerRef.current) {
                map.removeLayer(followMeMarkerRef.current);
                followMeMarkerRef.current = null;
            }
            if (geoWatchIdRef.current !== null) {
                navigator.geolocation.clearWatch(geoWatchIdRef.current);
                geoWatchIdRef.current = null;
            }
            return;
        }

        geoWatchIdRef.current = navigator.geolocation.watchPosition(
            (pos) => {
                const lat = pos.coords.latitude;
                const lng = pos.coords.longitude;
                if (followMeMarkerRef.current) {
                    followMeMarkerRef.current.setLatLng([lat, lng]);
                } else {
                    const marker = L.marker([lat, lng], {
                        icon: L.divIcon({
                            html: `<div class="text-blue-700 bg-white rounded-full border-2 border-blue-700 shadow w-5 h-5 flex items-center justify-center"><svg width="16" height="16" fill="currentColor" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6" fill="#2A81CB" opacity="0.5"/><circle cx="8" cy="8" r="3" fill="#2A81CB"/></svg></div>`,
                            className: "",
                        }),
                        zIndexOffset: 1000,
                    });
                    marker.addTo(map);
                    followMeMarkerRef.current = marker;
                }
            },
            () => {
                toast.error(t("Unable to access your location."));
                followMe.set(false);
            },
            { enableHighAccuracy: true, maximumAge: 10000, timeout: 20000 },
        );
        return () => {
            if (followMeMarkerRef.current) {
                map.removeLayer(followMeMarkerRef.current);
                followMeMarkerRef.current = null;
            }
            if (geoWatchIdRef.current !== null) {
                navigator.geolocation.clearWatch(geoWatchIdRef.current);
                geoWatchIdRef.current = null;
            }
        };
    }, [$followMe, map]);

    useEffect(() => {
        if (!map) return;

        map.eachLayer((layer: any) => {
            if (layer.permanentGeoJSON) map.removeLayer(layer);
        });

        if ($permanentOverlay === null) return;

        try {
            const overlay = L.geoJSON($permanentOverlay, {
                interactive: false,

                // @ts-expect-error Type hints force a Layer to be returned, but Leaflet accepts null as well
                // eslint-disable-next-line @typescript-eslint/no-unused-vars
                pointToLayer(geoJsonPoint, latlng) {
                    return null;
                },

                style(feature) {
                    return {
                        color: feature?.properties?.stroke,
                        weight: feature?.properties?.["stroke-width"],
                        opacity: feature?.properties?.["stroke-opacity"],
                        fillColor: feature?.properties?.fill,
                        fillOpacity: feature?.properties?.["fill-opacity"],
                    };
                },
            });
            // @ts-expect-error This is a check such that only this type of layer is removed
            overlay.permanentGeoJSON = true;
            overlay.addTo(map);
            overlay.bringToBack();
        } catch (e) {
            toast.error(t("Failed to display GeoJSON overlay: {0}", { 0: e }));
        }
    }, [$permanentOverlay, map]);

    return displayMap;
};
