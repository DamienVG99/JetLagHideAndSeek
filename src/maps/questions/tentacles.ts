import * as turf from "@turf/turf";

import { hiderMode, type HiderPoint } from "@/lib/context";
import { findTentacleLocations } from "@/maps/api";
import { findMetroLineSamples } from "@/maps/api/overpass";
import {
    arcBuffer,
    arcDistance,
    geoSpatialVoronoi,
    intersectWithAsync,
} from "@/maps/geo-utils";
import type { TentacleQuestion, Units } from "@/maps/schema";

const filterPointsWithinRadius = async (
    points: any,
    centerLng: number,
    centerLat: number,
    radius: number,
    unit: Units,
) => {
    if (
        centerLng === null ||
        centerLat === null ||
        radius === undefined ||
        radius === null
    ) {
        return points;
    }
    const center = turf.point([centerLng, centerLat]);

    const included = await Promise.all(
        points.features.map(async (feature: any) => {
            const coords =
                feature?.geometry?.coordinates ??
                (feature?.properties?.lon && feature?.properties?.lat
                    ? [feature.properties.lon, feature.properties.lat]
                    : null);

            if (!coords) return false;

            return (
                (await arcDistance(center, turf.point(coords), unit)) <= radius
            );
        }),
    );

    return turf.featureCollection(
        points.features.filter((_: any, index: number) => included[index]),
    );
};

/**
 * De punten voor de Voronoi: eigen plekken (binnen de straal), punten langs
 * metrolijnen, of de plekken uit Overpass.
 */
const tentacleSites = async (question: TentacleQuestion): Promise<any> => {
    if (question.locationType === "custom") {
        return filterPointsWithinRadius(
            turf.featureCollection(question.places),
            question.lng,
            question.lat,
            question.radius,
            question.unit,
        );
    }
    if (question.locationType === "metro_line") {
        return findMetroLineSamples(question);
    }
    return findTentacleLocations(question);
};

/**
 * Voronoi-cellen samengevoegd per naam: bij een metrolijn horen veel punten
 * (en dus cellen) bij dezelfde lijn.
 */
const cellsByName = (voronoi: any) => {
    const groups = new Map<string, any[]>();
    for (const feature of voronoi.features) {
        const name = feature?.properties?.site?.properties?.name;
        if (!feature?.geometry) continue;
        groups.set(name, [...(groups.get(name) ?? []), feature]);
    }
    return [...groups.entries()].map(([name, cells]) => {
        const merged =
            cells.length === 1
                ? cells[0]
                : turf.union(turf.featureCollection(cells));
        return { name, polygon: merged ?? cells[0] };
    });
};

export const adjustPerTentacle = async (
    question: TentacleQuestion,
    mapData: any,
) => {
    if (mapData === null) return;
    if (question.location === false) {
        throw new Error("Must have a location");
    }

    const points = await tentacleSites(question);

    const voronoi = geoSpatialVoronoi(points);

    const location = question.location;
    const correctPolygon = cellsByName(voronoi).find(
        ({ name }) => name === location.properties.name,
    )?.polygon;
    if (!correctPolygon) {
        return mapData;
    }

    const circle = await arcBuffer(
        turf.featureCollection([turf.point([question.lng, question.lat])]),
        question.radius,
        question.unit,
    );

    return intersectWithAsync(mapData, correctPolygon as any, circle);
};

export const hiderifyTentacles = async (
    question: TentacleQuestion,
    /** Andere plek dan hider mode (zoekers: gesimuleerd punt). */
    at?: HiderPoint,
) => {
    const $hiderMode = at ?? hiderMode.get();
    if ($hiderMode === false) {
        return question;
    }

    const points = await tentacleSites(question);

    const voronoi = geoSpatialVoronoi(points);

    const hider = turf.point([$hiderMode.longitude, $hiderMode.latitude]);
    const location = turf.point([question.lng, question.lat]);

    if ((await arcDistance(hider, location, question.unit)) > question.radius) {
        question.location = false;
        return question;
    }

    let correctLocation: any = null;

    const correctPolygon = voronoi.features.find(
        (feature: any, index: number) => {
            const pointIn =
                turf.booleanPointInPolygon(hider, feature.geometry) || false;

            if (pointIn) {
                correctLocation = points.features[index];
            }
            return pointIn;
        },
    );

    if (!correctPolygon) {
        return question;
    }

    question.location = correctLocation!;
    return question;
};

export const tentaclesPlanningPolygon = async (question: TentacleQuestion) => {
    const points = await tentacleSites(question);

    const voronoi = geoSpatialVoronoi(points);
    const circle = await arcBuffer(
        turf.featureCollection([turf.point([question.lng, question.lat])]),
        question.radius,
        question.unit,
    );

    const interiorVoronoi = cellsByName(voronoi)
        .map(({ polygon: feature }) =>
            turf.intersect(turf.featureCollection([feature, circle])),
        )
        .filter((feature) => feature !== null);

    return turf.combine(
        turf.featureCollection(
            interiorVoronoi
                .map((x: any) => turf.polygonToLine(x))
                .flatMap((line) =>
                    line.type === "FeatureCollection" ? line.features : [line],
                ),
        ),
    );
};
