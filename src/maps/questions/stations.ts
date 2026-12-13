import * as turf from "@turf/turf";
import type { Feature, MultiPolygon, Point, Polygon } from "geojson";
import osmtogeojson from "osmtogeojson";
import { toast } from "react-toastify";

import { t } from "@/i18n";
import {
    displayHidingZonesOptions,
    hidingRadius,
    hidingRadiusUnits,
} from "@/lib/context";
import { findPlacesInZone, trainLineNodeFinder } from "@/maps/api";
import { extractStationName, safeUnion } from "@/maps/geo-utils";

export type StationQuestion = {
    type:
        | "same-first-letter-station"
        | "same-length-station"
        | "same-train-line";
    same: boolean;
    lengthComparison?: "shorter" | "longer" | "same";
    lat: number;
    lng: number;
};

export const STATION_MATCHING_TYPES = [
    "same-first-letter-station",
    "same-length-station",
    "same-train-line",
];

/** Alle haltes in het speelgebied, van de soorten die in de zijbalk staan. */
export const findStations = async (): Promise<Feature<Point>[]> => {
    const options = displayHidingZonesOptions.get();
    const filters = options.length ? options : ["[railway=station]"];
    return osmtogeojson(
        await findPlacesInZone(
            filters[0],
            "Finding stations. This may take a while. Do not press any buttons while this is processing. Don't worry, it will be cached.",
            "nwr",
            "center",
            filters.slice(1),
        ),
    ).features.filter((x): x is Feature<Point> => x.geometry?.type === "Point");
};

/**
 * De haltes waar de verstopper volgens het antwoord kan zitten (los te
 * testen). `lineNodes` zijn de OSM-nummers van de haltes op de treinlijn.
 */
export const matchingStations = (
    stations: Feature<Point>[],
    seekerStation: Feature<Point>,
    question: Pick<StationQuestion, "type" | "same" | "lengthComparison">,
    lineNodes: number[] = [],
): Feature<Point>[] => {
    const seekerName: string | undefined = extractStationName(seekerStation);
    switch (question.type) {
        case "same-train-line":
            return stations.filter((station) => {
                const id = String(station.properties?.id ?? "");
                if (!id.includes("/")) return false;
                return (
                    lineNodes.includes(parseInt(id.split("/")[1])) ===
                    question.same
                );
            });
        case "same-first-letter-station": {
            if (!seekerName) return [];
            const letter = seekerName[0].toUpperCase();
            return stations.filter((station) => {
                const name: string | undefined = extractStationName(station);
                if (!name) return false;
                return (name[0].toUpperCase() === letter) === question.same;
            });
        }
        case "same-length-station": {
            if (!seekerName) return [];
            const comparison = question.lengthComparison ?? "same";
            return stations.filter((station) => {
                const name: string | undefined = extractStationName(station);
                if (!name) return false;
                if (comparison === "same")
                    return name.length === seekerName.length;
                return comparison === "shorter"
                    ? name.length < seekerName.length
                    : name.length > seekerName.length;
            });
        }
    }
};

/** Verstopgebieden (cirkels met de ingestelde straal) rond haltes. */
export const stationZones = (
    stations: Feature<Point>[],
    radius: number,
    units: turf.Units,
): Feature<Polygon | MultiPolygon> | false => {
    if (!stations.length) return false;
    return safeUnion(
        turf.featureCollection(
            stations.map((station) =>
                // De straal is een straal, geen diameter.
                turf.circle(station, radius, { steps: 32, units }),
            ),
        ),
    );
};

/**
 * Het gebied waar de verstopper zijn kan: de verstopgebieden rond de haltes
 * die bij het antwoord passen. `false` als er niets te berekenen valt.
 */
export const stationBoundary = async (question: StationQuestion) => {
    const stations = await findStations();
    if (!stations.length) return false;
    // De treinlijn zoeken lukt alleen vanaf een punt (node), niet vanaf een
    // gebouw of vlak.
    const candidates =
        question.type === "same-train-line"
            ? stations.filter((x) =>
                  String(x.properties?.id).startsWith("node/"),
              )
            : stations;
    if (!candidates.length) return false;
    const seeker = turf.nearestPoint(
        turf.point([question.lng, question.lat]),
        turf.featureCollection(candidates),
    ) as Feature<Point>;
    const lineNodes =
        question.type === "same-train-line"
            ? await trainLineNodeFinder(String(seeker.properties?.id ?? ""))
            : [];
    // Alleen de eigen halte gevonden: de lijn is dan niet te bepalen.
    if (question.type === "same-train-line" && lineNodes.length < 2) {
        toast.warning(
            t("No train line found for {0}", {
                0: extractStationName(seeker) ?? "",
            }),
        );
        return false;
    }
    return stationZones(
        matchingStations(stations, seeker, question, lineNodes),
        hidingRadius.get(),
        hidingRadiusUnits.get(),
    );
};
