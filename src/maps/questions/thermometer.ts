import * as turf from "@turf/turf";

import { hiderMode, type HiderPoint } from "@/lib/context";
import { intersectWithAsync } from "@/maps/geo-utils";
import { geoSpatialVoronoi } from "@/maps/geo-utils/voronoi";
import type { ThermometerQuestion } from "@/maps/schema";

export const adjustPerThermometer = async (
    question: ThermometerQuestion,
    mapData: any,
) => {
    if (mapData === null) return;

    const pointA = turf.point([question.lngA, question.latA]);
    const pointB = turf.point([question.lngB, question.latB]);

    const voronoi = geoSpatialVoronoi(turf.featureCollection([pointA, pointB]));

    // Zwaar rekenwerk in de worker (zie geo-utils/offMainThread)
    return intersectWithAsync(
        mapData,
        voronoi.features[question.warmer ? 1 : 0] as any,
    );
};

export const hiderifyThermometer = (
    question: ThermometerQuestion,
    /** Andere plek dan hider mode (zoekers: gesimuleerd punt). */
    at?: HiderPoint,
) => {
    const $hiderMode = at ?? hiderMode.get();
    if ($hiderMode === false) {
        return question;
    }

    const pointA = turf.point([question.lngA, question.latA]);
    const pointB = turf.point([question.lngB, question.latB]);

    const voronoi = geoSpatialVoronoi(turf.featureCollection([pointA, pointB]));

    const hiderPoint = turf.point([$hiderMode.longitude, $hiderMode.latitude]);
    const hiderRegion = turf.booleanPointInPolygon(
        hiderPoint,
        voronoi.features[1],
    )
        ? 1
        : 0;

    if (hiderRegion === 1) {
        question.warmer = true;
    } else {
        question.warmer = false;
    }

    return question;
};

export const thermometerPlanningPolygon = (question: ThermometerQuestion) => {
    const pointA = turf.point([question.lngA, question.latA]);
    const pointB = turf.point([question.lngB, question.latB]);

    const voronoi = geoSpatialVoronoi(turf.featureCollection([pointA, pointB]));

    return turf.featureCollection(
        voronoi.features
            .map((x: any) => turf.polygonToLine(x))
            .flatMap((line) =>
                line.type === "FeatureCollection" ? line.features : [line],
            ),
    );
};
