import esriConfig from "@arcgis/core/config.js";
import * as units from "@arcgis/core/core/units.js";
import * as geodesicBufferOperator from "@arcgis/core/geometry/operators/geodesicBufferOperator.js";
import * as geodeticDistanceOperator from "@arcgis/core/geometry/operators/geodeticDistanceOperator.js";
import Point from "@arcgis/core/geometry/Point.js";
import * as geometryJsonUtils from "@arcgis/core/geometry/support/jsonUtils.js";
import * as unionTypes from "@arcgis/core/unionTypes.js";
import { arcgisToGeoJSON, geojsonToArcGIS } from "@terraformer/arcgis";
import * as turf from "@turf/turf";
import type {
    Feature,
    FeatureCollection,
    Geometry,
    MultiPolygon,
} from "geojson";

export { geoSpatialVoronoi } from "@/maps/geo-utils/voronoi";

// De rekenmodule (pe-wasm) komt van de eigen site (zie astro.config.mjs),
// niet van js.arcgis.com.
if (typeof window !== "undefined") {
    esriConfig.assetsPath = `${import.meta.env.BASE_URL.replace(/\/$/, "")}/arcgis`;
}

// Zuivere geometrie staat in pureGeometry (ook bruikbaar in de worker).
export {
    holedMaskAsync,
    intersectWithAsync,
    modifyMapDataAsync,
} from "./offMainThread";
export { holedMask, modifyMapData, safeUnion } from "./pureGeometry";

const DEFAULT_BUFFER_UNIT = "miles";
const DEFAULT_DISTANCE_UNIT = "kilometers";

const toArcGISGeometry = (geometry: Feature | Geometry) =>
    geometryJsonUtils.fromJSON(
        geojsonToArcGIS("geometry" in geometry ? geometry.geometry : geometry),
    ) as unionTypes.GeometryUnion;

export const arcDistance = (
    first: Feature | Geometry,
    second: Feature | Geometry,
    unit: units.LengthUnit & turf.Units = DEFAULT_DISTANCE_UNIT,
) =>
    geodeticDistanceOperator
        .load()
        .then(() =>
            geodeticDistanceOperator.execute(
                toArcGISGeometry(first),
                toArcGISGeometry(second),
                { unit },
            ),
        );

export const arcBuffer = (
    geometry: FeatureCollection,
    distance: number,
    unit: units.LengthUnit & turf.Units = DEFAULT_BUFFER_UNIT,
) => {
    const arcgisGeometry = geometry.features.map((x) =>
        geometryJsonUtils.fromJSON(geojsonToArcGIS(x.geometry)),
    ) as unionTypes.GeometryUnion[];

    return innateArcBuffer(arcgisGeometry, distance, unit);
};

const innateArcBuffer = async (
    arcgisGeometry: unionTypes.GeometryUnion[],
    distance: number,
    unit: units.LengthUnit & turf.Units = DEFAULT_BUFFER_UNIT,
) => {
    await geodesicBufferOperator.load();

    const bufferedGeometry = geodesicBufferOperator.executeMany(
        arcgisGeometry,
        Array(arcgisGeometry.length).fill(distance),
        {
            union: true,
            unit: unit,
            maxDeviation: turf.convertLength(3, "feet", unit),
        },
    );

    return turf.combine(
        turf.featureCollection([
            turf.feature(arcgisToGeoJSON(bufferedGeometry[0] as any)),
        ]) as any,
    ).features[0] as Feature<MultiPolygon>;
};

export const arcBufferToPoint = async (
    geometry: FeatureCollection,
    lat: number,
    lng: number,
) => {
    const point = new Point({
        latitude: lat,
        longitude: lng,
    });

    const arcgisGeometry = geometry.features.map((x) =>
        geometryJsonUtils.fromJSON(geojsonToArcGIS(x.geometry)),
    ) as unionTypes.GeometryUnion[];

    await geodeticDistanceOperator.load();

    const distances = arcgisGeometry.map((x) =>
        geodeticDistanceOperator.execute(x, point, {
            unit: DEFAULT_BUFFER_UNIT,
        }),
    );

    return innateArcBuffer(arcgisGeometry, Math.min(...distances));
};
