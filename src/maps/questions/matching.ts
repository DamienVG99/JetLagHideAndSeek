import * as turf from "@turf/turf";
import type {
    Feature,
    FeatureCollection,
    MultiPolygon,
    Point,
    Polygon,
} from "geojson";
import _ from "lodash";
import osmtogeojson from "osmtogeojson";
import { toast } from "react-toastify";

import { t } from "@/i18n";
import {
    displayHidingZonesOptions,
    hiderMode,
    type HiderPoint,
    hidingRadius,
    hidingRadiusUnits,
    mapGeoJSON,
    mapGeoLocation,
    polyGeoJSON,
} from "@/lib/context";
import {
    findAdminBoundary,
    findCommercialAirportsInZone,
    findPlacesInZone,
    getOverpassData,
    LOCATION_FIRST_TAG,
    nearestToQuestion,
    prettifyLocation,
    trainLineNodeFinder,
} from "@/maps/api";
import {
    areaBetween,
    elevationBand,
    loadElevation,
} from "@/maps/api/elevation";
import { holedMask, modifyMapData, safeUnion } from "@/maps/geo-utils";
import { geoSpatialVoronoi } from "@/maps/geo-utils";
import type {
    APILocations,
    HomeGameMatchingQuestions,
    MatchingQuestion,
} from "@/maps/schema";

import { nearestPois } from "./poi-limit";
import {
    STATION_MATCHING_TYPES,
    stationBoundary,
    type StationQuestion,
} from "./stations";

export const findMatchingPlaces = async (question: MatchingQuestion) => {
    switch (question.type) {
        case "airport": {
            return await findCommercialAirportsInZone();
        }
        case "major-city": {
            return (
                await findPlacesInZone(
                    '[place=city]["population"~"^[1-9]+[0-9]{6}$"]', // The regex is faster than (if:number(t["population"])>1000000)
                    "Finding cities...",
                )
            ).elements.map((x: any) =>
                turf.point([
                    x.center ? x.center.lon : x.lon,
                    x.center ? x.center.lat : x.lat,
                ]),
            );
        }
        case "custom-points": {
            return question.geo!;
        }
        case "aquarium-full":
        case "zoo-full":
        case "theme_park-full":
        case "peak-full":
        case "museum-full":
        case "hospital-full":
        case "cinema-full":
        case "library-full":
        case "golf_course-full":
        case "consulate-full":
        case "park-full": {
            const location = question.type.split("-full")[0] as APILocations;

            const data = await findPlacesInZone(
                `[${LOCATION_FIRST_TAG[location]}=${location}]`,
                `Finding ${prettifyLocation(location, true).toLowerCase()}...`,
                "nwr",
                "center",
                [],
                60,
            );

            if (data.remark && data.remark.startsWith("runtime error")) {
                toast.error(
                    t("Error finding {places}. Try again in a moment.", {
                        places: t(
                            prettifyLocation(location, true),
                        ).toLowerCase(),
                    }),
                );
                return [];
            }

            return data.elements.map((x: any) =>
                turf.point([
                    x.center ? x.center.lon : x.lon,
                    x.center ? x.center.lat : x.lat,
                ]),
            );
        }
    }
};

/** Hoe ver van de straat je nog "op" die straat of dat pad bent (km). */
export const STREET_WIDTH_KM = 0.03;

const isArea = (x: Feature): x is Feature<Polygon | MultiPolygon> =>
    !!x.geometry &&
    (x.geometry.type === "Polygon" || x.geometry.type === "MultiPolygon");

/** Overpass-tekst tussen aanhalingstekens veilig maken. */
const quote = (text: string) =>
    text.replace(/\\/g, "\\\\").replace(/"/g, '\\"');

/**
 * Zelfde straat of pad: de dichtstbijzijnde straat met een naam bij de
 * zoekers, en daarvan alle stukken met dezelfde naam in het speelgebied,
 * met een strook van STREET_WIDTH_KM eromheen.
 */
export const sameStreetArea = async (lat: number, lng: number) => {
    const near = osmtogeojson(
        await getOverpassData(
            `[out:json][timeout:25];way(around:100,${lat},${lng})[highway][name];out geom;`,
            "Finding the nearest street...",
        ),
    ).features.filter((f: any) => f.geometry?.type === "LineString");
    if (!near.length) {
        toast.error(t("No street or path with a name found here"));
        throw new Error("No street found");
    }
    const point = turf.point([lng, lat]);
    const nearest = _.minBy(near, (f: any) =>
        turf.pointToLineDistance(point, f),
    ) as any;
    const name: string = nearest.properties.name;
    const ways = osmtogeojson(
        await findPlacesInZone(
            `[highway][name="${quote(name)}"]`,
            `Finding ${name}...`,
            "way",
            "geom",
        ),
    ).features.filter((f: any) => f.geometry?.type === "LineString");
    return streetArea(ways.length ? ways : [nearest]);
};

/** Strook rond de stukken van een straat (los te testen). */
export const streetArea = (ways: Feature[]) =>
    safeUnion(
        turf.featureCollection(
            ways
                .map((way) =>
                    turf.buffer(way as any, STREET_WIDTH_KM, {
                        units: "kilometers",
                    }),
                )
                .filter((x): x is Feature<Polygon | MultiPolygon> => !!x),
        ),
    );

/**
 * Zelfde landmassa: het kleinste eiland (place=island/islet) waar de zoekers
 * op staan, of anders het vasteland, dat is het speelgebied zonder eilanden.
 */
export const sameLandmassArea = async (lat: number, lng: number) => {
    const islands = osmtogeojson(
        await findPlacesInZone(
            '[place~"^(island|islet)$"]',
            "Finding islands...",
            "wr",
            "geom",
            [],
            60,
        ),
    ).features.filter(isArea);
    const $mapGeoJSON = mapGeoJSON.get();
    const bbox = $mapGeoJSON
        ? turf.bbox($mapGeoJSON)
        : turf.bbox(turf.point([lng, lat]));
    return landmassArea(islands, lat, lng, bbox);
};

/** Het eiland onder het punt, of het gebied zonder eilanden (los te testen). */
export const landmassArea = (
    islands: Feature<Polygon | MultiPolygon>[],
    lat: number,
    lng: number,
    bbox: number[],
) => {
    const point = turf.point([lng, lat]);
    const on = islands.filter((island) =>
        turf.booleanPointInPolygon(point, island),
    );
    if (on.length) return _.minBy(on, (island) => turf.area(island))!;
    const everything = turf.bboxPolygon(bbox as any);
    if (!islands.length) return everything;
    return (
        turf.difference(
            turf.featureCollection([
                everything,
                safeUnion(turf.featureCollection(islands)),
            ]),
        ) ?? everything
    );
};

/**
 * Lengte-/breedtegraad: de strook met dezelfde hele graad (zonder afronden),
 * of bij `precision` extra decimalen een smallere strook. Los te testen.
 */
export const degreeStrip = (
    axis: "lng" | "lat",
    value: number,
    bbox: number[],
    precision = 0,
): Feature<Polygon> => {
    const step = 10 ** -precision;
    const low = Math.floor(value / step + 1e-9) * step;
    const high = low + step;
    const pad = 0.5;
    const [w, s, e, n] = bbox;
    return axis === "lng"
        ? turf.bboxPolygon([low, s - pad, high, n + pad])
        : turf.bboxPolygon([w - pad, low, e + pad, high]);
};

export const determineMatchingBoundary: (
    question: MatchingQuestion,
) => Promise<any> = _.memoize(
    async (question: MatchingQuestion): Promise<any> => {
        let boundary;

        switch (question.type) {
            case "aquarium":
            case "zoo":
            case "theme_park":
            case "peak":
            case "museum":
            case "hospital":
            case "cinema":
            case "library":
            case "golf_course":
            case "consulate":
            case "park":
                // Zelfde berekening als de "-full"-variant: het gebied rond
                // het dichtstbijzijnde exemplaar (Voronoi), ook zonder dat je
                // in de zijbalk op een verstopgebied klikt.
                return determineMatchingBoundary({
                    ...question,
                    type: `${question.type}-full`,
                } as MatchingQuestion);
            case "same-first-letter-station":
            case "same-length-station":
            case "same-train-line": {
                return false;
            }
            case "custom-zone": {
                boundary = question.geo;
                break;
            }
            case "same-street": {
                boundary = await sameStreetArea(question.lat, question.lng);
                break;
            }
            case "same-longitude":
            case "same-latitude": {
                const bbox = turf.bbox(
                    mapGeoJSON.get() ??
                        turf.point([question.lng, question.lat]),
                );
                const lng = question.type === "same-longitude";
                boundary = degreeStrip(
                    lng ? "lng" : "lat",
                    lng ? question.lng : question.lat,
                    bbox,
                    question.precision ?? 0,
                );
                break;
            }
            case "same-elevation": {
                const bbox = turf.bbox(
                    mapGeoJSON.get() ??
                        turf.point([question.lng, question.lat]),
                );
                const elevation = await loadElevation(bbox);
                const height = elevation(question.lat, question.lng);
                if (Number.isNaN(height)) {
                    toast.error(t("No elevation data for this location"));
                    throw new Error("No elevation data");
                }
                boundary = areaBetween(
                    bbox,
                    elevation,
                    ...elevationBand(height),
                );
                break;
            }
            case "same-landmass": {
                boundary = await sameLandmassArea(question.lat, question.lng);
                break;
            }
            case "zone": {
                boundary = await findAdminBoundary(
                    question.lat,
                    question.lng,
                    question.cat.adminLevel,
                );

                if (!boundary) {
                    toast.error(t("No boundary found for this zone"));
                    throw new Error("No boundary found");
                }
                break;
            }
            case "letter-zone": {
                const zone = await findAdminBoundary(
                    question.lat,
                    question.lng,
                    question.cat.adminLevel,
                );

                if (!zone) {
                    toast.error(t("No boundary found for this zone"));
                    throw new Error("No boundary found");
                }

                let englishName = zone.properties?.["name:en"];

                if (!englishName) {
                    const name = zone.properties?.name;

                    if (/^[a-zA-Z]$/.test(name[0])) {
                        englishName = name;
                    } else {
                        toast.error(t("No English name found for this zone"));
                        throw new Error("No English name");
                    }
                }

                const letter = englishName[0].toUpperCase();

                boundary = turf.featureCollection(
                    osmtogeojson(
                        await findPlacesInZone(
                            `[admin_level=${question.cat.adminLevel}]["name:en"~"^${letter}.+"]`, // Regex is faster than filtering afterward
                            `Finding zones that start with the same letter (${letter})...`,
                            "relation",
                            "geom",
                            [
                                `[admin_level=${question.cat.adminLevel}]["name"~"^${letter}.+"]`,
                            ], // Regex is faster than filtering afterward
                        ),
                    ).features.filter(
                        (x): x is Feature<Polygon | MultiPolygon> =>
                            x.geometry &&
                            (x.geometry.type === "Polygon" ||
                                x.geometry.type === "MultiPolygon"),
                    ),
                );

                // It's either simplify or crash. Technically this could be bad if someone's hiding zone was inside multiple zones, but that's unlikely.
                boundary = safeUnion(
                    turf.simplify(boundary, {
                        tolerance: 0.001,
                        highQuality: true,
                        mutate: true,
                    }),
                );

                break;
            }
            case "airport":
            case "major-city":
            case "aquarium-full":
            case "zoo-full":
            case "theme_park-full":
            case "peak-full":
            case "museum-full":
            case "hospital-full":
            case "cinema-full":
            case "library-full":
            case "golf_course-full":
            case "consulate-full":
            case "park-full":
            case "custom-points": {
                const data = await findMatchingPlaces(question);
                if (!data || data.length < 2) return false;

                // Alleen de punten rond de zoekers bepalen hun cel.
                const points: Feature<Point>[] = Array.isArray(data)
                    ? data
                    : (data as FeatureCollection<Point>).features;
                const voronoi = geoSpatialVoronoi(
                    turf.featureCollection(
                        nearestPois(points, question.lat, question.lng),
                    ),
                );
                const point = turf.point([question.lng, question.lat]);

                for (const feature of voronoi.features) {
                    if (turf.booleanPointInPolygon(point, feature)) {
                        boundary = feature;
                        break;
                    }
                }
                break;
            }
        }

        return boundary;
    },
    (question: MatchingQuestion & { geo?: unknown; cat?: unknown }) =>
        JSON.stringify({
            type: question.type,
            lat: question.lat,
            lng: question.lng,
            cat: question.cat,
            geo: question.geo,
            // Voor de haltevragen
            zone: [hidingRadius.get(), hidingRadiusUnits.get()],
            stops: displayHidingZonesOptions.get(),
            entirety: polyGeoJSON.get()
                ? polyGeoJSON.get()
                : mapGeoLocation.get(),
        }),
);

export const adjustPerMatching = async (
    question: MatchingQuestion,
    mapData: any,
) => {
    if (mapData === null) return;

    if (STATION_MATCHING_TYPES.includes(question.type)) {
        // Verstopgebieden rond de haltes die bij het antwoord passen.
        const zones = await stationBoundary(question as StationQuestion);
        return zones ? modifyMapData(mapData, zones, true) : mapData;
    }

    const boundary = await determineMatchingBoundary(question);

    if (boundary === false) {
        return mapData;
    }

    return modifyMapData(mapData, boundary, question.same);
};

export const hiderifyMatching = async (
    question: MatchingQuestion,
    /** Andere plek dan hider mode (zoekers: gesimuleerd punt). */
    at?: HiderPoint,
) => {
    const $hiderMode = at ?? hiderMode.get();
    if ($hiderMode === false) {
        return question;
    }

    if (
        [
            "aquarium",
            "zoo",
            "theme_park",
            "peak",
            "museum",
            "hospital",
            "cinema",
            "library",
            "golf_course",
            "consulate",
            "park",
        ].includes(question.type)
    ) {
        const questionNearest = await nearestToQuestion(
            question as HomeGameMatchingQuestions,
        );
        const hiderNearest = await nearestToQuestion({
            lat: $hiderMode.latitude,
            lng: $hiderMode.longitude,
            same: true,
            type: (question as HomeGameMatchingQuestions).type,
            drag: false,
            color: "black",
            collapsed: false,
            hidden: false,
        });

        question.same =
            questionNearest.properties.name === hiderNearest.properties.name;

        return question;
    }

    if (
        question.type === "same-first-letter-station" ||
        question.type === "same-length-station" ||
        question.type === "same-train-line"
    ) {
        const hiderPoint = turf.point([
            $hiderMode.longitude,
            $hiderMode.latitude,
        ]);
        const seekerPoint = turf.point([question.lng, question.lat]);

        const places = osmtogeojson(
            await findPlacesInZone(
                "[railway=station]",
                "Finding train stations. This may take a while. Do not press any buttons while this is processing. Don't worry, it will be cached.",
                "node",
            ),
        ) as FeatureCollection<Point>;

        const nearestHiderTrainStation = turf.nearestPoint(hiderPoint, places);
        const nearestSeekerTrainStation = turf.nearestPoint(
            seekerPoint,
            places,
        );

        if (question.type === "same-train-line") {
            const nodes = await trainLineNodeFinder(
                nearestSeekerTrainStation.properties.id,
            );

            const hiderId = parseInt(
                nearestHiderTrainStation.properties.id.split("/")[1],
            );

            if (nodes.includes(hiderId)) {
                question.same = true;
            } else {
                question.same = false;
            }
        }

        const hiderEnglishName =
            nearestHiderTrainStation.properties["name:en"] ||
            nearestHiderTrainStation.properties.name;
        const seekerEnglishName =
            nearestSeekerTrainStation.properties["name:en"] ||
            nearestSeekerTrainStation.properties.name;

        if (!hiderEnglishName || !seekerEnglishName) {
            return question;
        }

        if (question.type === "same-first-letter-station") {
            if (
                hiderEnglishName[0].toUpperCase() ===
                seekerEnglishName[0].toUpperCase()
            ) {
                question.same = true;
            } else {
                question.same = false;
            }
        } else if (question.type === "same-length-station") {
            if (hiderEnglishName.length === seekerEnglishName.length) {
                question.lengthComparison = "same";
            } else if (hiderEnglishName.length < seekerEnglishName.length) {
                question.lengthComparison = "shorter";
            } else {
                question.lengthComparison = "longer";
            }
        }

        return question;
    }

    const $mapGeoJSON = mapGeoJSON.get();
    if ($mapGeoJSON === null) return question;

    let feature = null;

    try {
        feature = holedMask((await adjustPerMatching(question, $mapGeoJSON))!);
    } catch {
        try {
            feature = await adjustPerMatching(question, {
                type: "FeatureCollection",
                features: [holedMask($mapGeoJSON)],
            });
        } catch {
            return question;
        }
    }

    if (feature === null || feature === undefined) return question;

    const hiderPoint = turf.point([$hiderMode.longitude, $hiderMode.latitude]);

    if (turf.booleanPointInPolygon(hiderPoint, feature)) {
        question.same = !question.same;
    }

    return question;
};

export const matchingPlanningPolygon = async (question: MatchingQuestion) => {
    try {
        const boundary = await determineMatchingBoundary(question);

        if (boundary === false) {
            return false;
        }

        return turf.polygonToLine(boundary);
    } catch {
        return false;
    }
};
