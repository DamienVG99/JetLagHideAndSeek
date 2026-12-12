// Zuivere geometrie (alleen Turf): kan zowel op de hoofdthread als in de
// geometry-worker draaien. Geen imports uit de app (instellingen, kaart).
import * as turf from "@turf/turf";
import type {
    Feature,
    FeatureCollection,
    MultiPolygon,
    Polygon,
} from "geojson";

/** De hele wereld, als basis voor het "masker" rond het speelgebied. */
const WORLD: Feature<Polygon> = {
    type: "Feature",
    properties: {},
    geometry: {
        type: "Polygon",
        coordinates: [
            [
                [-180, -90],
                [180, -90],
                [180, 90],
                [-180, 90],
                [-180, -90],
            ],
        ],
    },
};

export const safeUnion = (input: FeatureCollection<Polygon | MultiPolygon>) => {
    if (input.features.length === 1) return input.features[0];
    const union = turf.union(input);
    if (union) return union;
    throw new Error("No features");
};

export const holedMask = (
    input:
        | Feature<Polygon | MultiPolygon>
        | FeatureCollection<Polygon | MultiPolygon>,
) =>
    turf.difference(
        turf.featureCollection([
            WORLD,
            "features" in input ? safeUnion(input) : input,
        ]),
    );

export const modifyMapData = (
    mapData: FeatureCollection<Polygon | MultiPolygon>,
    modifications:
        | FeatureCollection<Polygon | MultiPolygon>
        | Feature<Polygon | MultiPolygon>,
    withinModifications: boolean,
) => {
    const safeModifications =
        "features" in modifications ? safeUnion(modifications) : modifications;
    if (withinModifications) {
        return turf.intersect(
            turf.featureCollection([safeUnion(mapData), safeModifications]),
        );
    }
    return turf.intersect(
        turf.featureCollection([
            safeUnion(mapData),
            holedMask(safeModifications)!,
        ]),
    );
};

/** Doorsnede van het speelgebied met één of meer andere vlakken. */
export const intersectWith = (
    mapData: FeatureCollection<Polygon | MultiPolygon>,
    ...others: Feature<Polygon | MultiPolygon>[]
) => turf.intersect(turf.featureCollection([safeUnion(mapData), ...others]));

export const OPS = { holedMask, modifyMapData, intersectWith };
export type GeometryOp = keyof typeof OPS;
