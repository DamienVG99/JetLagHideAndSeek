import * as turf from "@turf/turf";

import { hiderMode, type HiderPoint } from "@/lib/context";
import { arcBuffer, arcDistance, modifyMapDataAsync } from "@/maps/geo-utils";
import type { RadiusQuestion } from "@/maps/schema";

export const adjustPerRadius = async (
    question: RadiusQuestion,
    mapData: any,
) => {
    if (mapData === null) return;

    const point = turf.point([question.lng, question.lat]);
    const circle = await arcBuffer(
        turf.featureCollection([point]),
        question.radius,
        question.unit,
    );

    // Zwaar rekenwerk in de worker (zie geo-utils/offMainThread)
    return modifyMapDataAsync(mapData, circle, question.within);
};

export const hiderifyRadius = async (
    question: RadiusQuestion,
    /** Andere plek dan hider mode (zoekers: gesimuleerd punt). */
    at?: HiderPoint,
) => {
    const $hiderMode = at ?? hiderMode.get();
    if ($hiderMode === false) {
        return question;
    }

    const distance = await arcDistance(
        turf.point([question.lng, question.lat]),
        turf.point([$hiderMode.longitude, $hiderMode.latitude]),
        question.unit,
    );

    if (distance <= question.radius) {
        question.within = true;
    } else {
        question.within = false;
    }

    return question;
};

export const radiusPlanningPolygon = async (question: RadiusQuestion) => {
    const point = turf.point([question.lng, question.lat]);
    const circle = await arcBuffer(
        turf.featureCollection([point]),
        question.radius,
        question.unit,
    );

    return turf.polygonToLine(circle);
};
