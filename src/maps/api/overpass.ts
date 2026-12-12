import * as turf from "@turf/turf";
import type {
    Feature,
    FeatureCollection,
    GeoJSON,
    MultiPolygon,
    Polygon,
} from "geojson";
import _ from "lodash";
import osmtogeojson from "osmtogeojson";
import { toast } from "react-toastify";

import { t } from "@/i18n";
import {
    additionalMapGeoLocations,
    mapGeoLocation,
    overpassCustomHost,
    overpassHost,
    polyGeoJSON,
} from "@/lib/context";
import { safeUnion } from "@/maps/geo-utils";

import { cacheFetch, cacheFetchFirst, determineCache } from "./cache";
import {
    LOCATION_FIRST_TAG,
    NOMINATIM_LOOKUP_API,
    OVERPASS_HOSTS,
    SELF_HOSTED_OVERPASS,
} from "./constants";
import type {
    EncompassingTentacleQuestionSchema,
    HomeGameMatchingQuestions,
    HomeGameMeasuringQuestions,
    QuestionSpecificLocation,
} from "./types";
import { CacheType } from "./types";

type TentacleLocationQuery = Pick<
    EncompassingTentacleQuestionSchema,
    "lat" | "lng" | "radius" | "unit"
> & {
    locationType:
        | EncompassingTentacleQuestionSchema["locationType"]
        | "metro_line";
};

/**
 * Overpass mirrors sometimes answer 200 with an HTML error page (e.g. a
 * missing database) or with JSON carrying a "runtime error" remark (timeouts,
 * out of memory) and partial data. Neither may be used or cached.
 */
export const isValidOverpassResponse = async (response: Response) => {
    const data = JSON.parse(await response.text());
    if (!data || !Array.isArray(data.elements)) return false;
    if (typeof data.remark === "string" && /error/i.test(data.remark)) {
        return false;
    }
    return true;
};

/** Zonder eigen server: na zoveel ms ook de volgende server proberen. */
const PUBLIC_HEDGE_MS = 5000;
/**
 * Met eigen server: die eerst de tijd geven. Is hij er niet (of nog aan het
 * importeren), dan antwoordt hij meteen met een fout en gaat de app direct
 * door naar de publieke servers.
 */
const SELF_HOSTED_HEDGE_MS = 20000;

export const getOverpassData = async (
    query: string,
    loadingText?: string,
    cacheType: CacheType = CacheType.CACHE,
    {
        selfHostedOnly = false,
    }: {
        /** Alleen de eigen server; bij een fout een lege uitkomst, geen melding. */
        selfHostedOnly?: boolean;
    } = {},
) => {
    const encodedQuery = encodeURIComponent(query);
    const allHostUrls = Object.values(OVERPASS_HOSTS);
    const selectedHost = overpassHost.get();
    const customUrl = overpassCustomHost.get();

    const primaryBaseUrl =
        selectedHost === "custom"
            ? customUrl || allHostUrls[0]
            : selectedHost || allHostUrls[0];
    const fallbackBaseUrls = allHostUrls.filter((h) => h !== primaryBaseUrl);

    // Our own server first (fast, no queue); it answers 502 at once while it
    // is still importing, so the public hosts take over without delay.
    const baseUrls = _.uniq(
        [SELF_HOSTED_OVERPASS, primaryBaseUrl, ...fallbackBaseUrls].filter(
            Boolean,
        ),
    );

    const urls = (selfHostedOnly ? [SELF_HOSTED_OVERPASS] : baseUrls).map(
        (base) => `${base}?data=${encodedQuery}`,
    );

    let response: Response;
    try {
        response = await cacheFetchFirst(
            urls,
            loadingText,
            cacheType,
            SELF_HOSTED_OVERPASS ? SELF_HOSTED_HEDGE_MS : PUBLIC_HEDGE_MS,
            isValidOverpassResponse,
        );
    } catch (e) {
        console.log(e);
        if (selfHostedOnly) return null;
        toast.error(t("Could not load data from Overpass"), {
            toastId: "overpass-error",
        });
        return { elements: [] };
    }

    if (!response.ok && selfHostedOnly) return null;
    if (!response.ok) {
        toast.error(
            `Could not load data from Overpass: ${response.status} ${response.statusText}`,
            { toastId: "overpass-error" },
        );
        return { elements: [] };
    }

    const data = await response.json();
    return data;
};

const geoJSONMemo = new Map<string, Promise<any>>();

const isPolygonFeature = (feature: any) =>
    feature?.geometry?.type === "Polygon" ||
    feature?.geometry?.type === "MultiPolygon";

/** Nominatim answers 200 with an empty list for unknown or pointless ids. */
export const isValidNominatimResponse = async (response: Response) => {
    const data = JSON.parse(await response.text());
    return (
        Array.isArray(data?.features) && data.features.some(isPolygonFeature)
    );
};

// Nominatim's usage policy allows at most one request per second.
let nominatimQueue: Promise<unknown> = Promise.resolve();
const NOMINATIM_SPACING_MS = 1100;

const fetchGeoJSONFromNominatim = async (
    osmId: string,
    osmTypeLetter: "W" | "R" | "N",
) => {
    const url =
        `${NOMINATIM_LOOKUP_API}?osm_ids=${osmTypeLetter}${osmId}` +
        // Full detail: adjacent regions must share exactly the same border,
        // otherwise their union leaves thin gaps. Simplify after the union.
        "&format=geojson&polygon_geojson=1";

    const request = nominatimQueue.then(() =>
        cacheFetchFirst(
            [url],
            "Loading map data...",
            CacheType.PERMANENT_CACHE,
            undefined,
            isValidNominatimResponse,
        ),
    );
    nominatimQueue = request
        .catch(() => undefined)
        .then(() => new Promise((r) => setTimeout(r, NOMINATIM_SPACING_MS)));

    const response = await request;
    if (!response.ok) throw new Error(`Nominatim: ${response.status}`);
    const data = await response.json();
    return turf.featureCollection(
        data.features
            .filter(isPolygonFeature)
            .map((feature: any) => ({ ...feature, properties: {} })),
    );
};

const fetchGeoJSONFromOverpass = async (
    osmId: string,
    osmTypeLetter: "W" | "R" | "N",
    selfHostedOnly = false,
): Promise<any> => {
    const osmTypeMap: { [key: string]: string } = {
        W: "way",
        R: "relation",
        N: "node",
    };
    const osmType = osmTypeMap[osmTypeLetter];
    const query = `[out:json];${osmType}(${osmId});out geom;`;
    const data = await getOverpassData(
        query,
        "Loading map data...",
        CacheType.PERMANENT_CACHE,
        { selfHostedOnly },
    );
    if (!data) throw new Error("Own Overpass server did not answer");
    const geo = osmtogeojson(data);
    return {
        ...geo,
        features: geo.features.filter(
            (feature: any) => feature.geometry.type !== "Point",
        ),
    };
};

const fetchGeoJSON = async (
    osmId: string,
    osmTypeLetter: "W" | "R" | "N",
): Promise<any> => {
    // Eigen Overpass-server eerst: geen limieten en geen externe dienst.
    if (SELF_HOSTED_OVERPASS) {
        try {
            const geo = await fetchGeoJSONFromOverpass(
                osmId,
                osmTypeLetter,
                true,
            );
            if (geo.features.length) return geo;
        } catch (e) {
            console.log("Own Overpass failed, trying Nominatim", e);
        }
    }
    try {
        return await fetchGeoJSONFromNominatim(osmId, osmTypeLetter);
    } catch (e) {
        console.log("Nominatim failed, falling back to Overpass", e);
        return fetchGeoJSONFromOverpass(osmId, osmTypeLetter);
    }
};

/**
 * Returns the boundary of an OSM object as GeoJSON. Results are memoized in
 * memory so repeated lookups skip the cache read, JSON parse and osmtogeojson
 * conversion. Callers must not mutate the returned object.
 */
export const determineGeoJSON = (
    osmId: string,
    osmTypeLetter: "W" | "R" | "N",
): Promise<any> => {
    const key = `${osmTypeLetter}${osmId}`;
    let promise = geoJSONMemo.get(key);
    if (!promise) {
        promise = fetchGeoJSON(osmId, osmTypeLetter).then((geo) => {
            // Don't remember failed/empty lookups so they can be retried
            if (!geo.features.length) geoJSONMemo.delete(key);
            return geo;
        });
        promise.catch(() => geoJSONMemo.delete(key));
        geoJSONMemo.set(key, promise);
    }
    return promise;
};

/** Afstand tussen de punten waarmee een metrolijn benaderd wordt. */
const METRO_SAMPLE_KM = 0.25;
const METRO_MAX_SAMPLES = 6000;

/**
 * Metrolijnen (route=subway) die binnen de straal komen, als punten langs de
 * lijn met de naam van de lijn. Zo werkt de Voronoi van tentacles ook voor
 * lijnen: de cellen met dezelfde naam samen zijn "het dichtst bij die lijn".
 */
export const findMetroLineSamples = async (
    question: TentacleLocationQuery,
    text: string = "Determining metro lines...",
) => {
    const query = `
[out:json][timeout:60];
rel["route"="subway"](around:${turf.convertLength(
        question.radius,
        question.unit,
        "meters",
    )}, ${question.lat}, ${question.lng});
out geom;
    `;
    const data = await getOverpassData(query, text);
    const lines: { name: string; ways: [number, number][][] }[] = [];
    for (const element of data.elements ?? []) {
        if (element.type !== "relation") continue;
        const tags = element.tags ?? {};
        const name: string | undefined =
            tags.ref ?? tags["name:en"] ?? tags.name;
        if (!name) continue;
        const ways = (element.members ?? [])
            .filter((m: any) => m.type === "way" && m.geometry?.length > 1)
            .map((m: any) =>
                m.geometry.map((g: any) => [g.lon, g.lat] as [number, number]),
            );
        // Beide richtingen van een lijn zijn aparte relaties: één naam.
        const known = lines.find((l) => l.name === name);
        if (known) known.ways.push(...ways);
        else lines.push({ name, ways });
    }
    const length = lines
        .flatMap((l) => l.ways)
        .reduce((sum, way) => sum + turf.length(turf.lineString(way)), 0);
    const step = Math.max(METRO_SAMPLE_KM, length / METRO_MAX_SAMPLES);
    const samples = turf.points([]);
    const seen = new Set<string>();
    for (const line of lines) {
        for (const way of line.ways) {
            const ls = turf.lineString(way);
            const wayLength = turf.length(ls);
            for (let d = 0; d <= wayLength; d += step) {
                const [lng, lat] = turf.along(ls, d).geometry.coordinates;
                // Dezelfde plek één keer (gedeeld spoor, heen en terug).
                const key = `${lng.toFixed(4)},${lat.toFixed(4)}`;
                if (seen.has(key)) continue;
                seen.add(key);
                samples.features.push(
                    turf.point([lng, lat], { name: line.name }),
                );
            }
        }
    }
    return samples;
};

/** Eén punt per metrolijn: het punt van de lijn dat het dichtst bij het midden ligt. */
const metroLineLocations = async (
    question: TentacleLocationQuery,
    text?: string,
) => {
    const samples = await findMetroLineSamples(question, text);
    const center = turf.point([question.lng, question.lat]);
    const nearest = new Map<string, { d: number; f: any }>();
    for (const f of samples.features) {
        const d = turf.distance(center, f);
        const name = f.properties!.name as string;
        const best = nearest.get(name);
        if (!best || d < best.d) nearest.set(name, { d, f });
    }
    return turf.featureCollection([...nearest.values()].map(({ f }) => f));
};

export const findTentacleLocations = async (
    question: TentacleLocationQuery,
    text: string = "Determining tentacle locations...",
) => {
    if (question.locationType === "metro_line") {
        return metroLineLocations(question, text);
    }
    const query = `
[out:json][timeout:25];
nwr["${LOCATION_FIRST_TAG[question.locationType]}"="${question.locationType}"](around:${turf.convertLength(
        question.radius,
        question.unit,
        "meters",
    )}, ${question.lat}, ${question.lng});
out center;
    `;
    const data = await getOverpassData(query, text);
    const elements = data.elements;
    const response = turf.points([]);
    elements.forEach((element: any) => {
        if (!element.tags["name"] && !element.tags["name:en"]) return;
        if (element.lat && element.lon) {
            const name = element.tags["name:en"] ?? element.tags["name"];
            if (
                response.features.find(
                    (feature: any) => feature.properties.name === name,
                )
            )
                return;
            response.features.push(
                turf.point([element.lon, element.lat], { name }),
            );
        }
        if (!element.center || !element.center.lon || !element.center.lat)
            return;
        const name = element.tags["name:en"] ?? element.tags["name"];
        if (
            response.features.find(
                (feature: any) => feature.properties.name === name,
            )
        )
            return;
        response.features.push(
            turf.point([element.center.lon, element.center.lat], { name }),
        );
    });
    return response;
};

export const findAdminBoundary = async (
    latitude: number,
    longitude: number,
    adminLevel: 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10,
) => {
    const query = `
[out:json];
is_in(${latitude}, ${longitude})->.a;
rel(pivot.a)["admin_level"="${adminLevel}"];
out geom;
    `;
    const data = await getOverpassData(query, "Determining matching zone...");
    const geo = osmtogeojson(data);
    return geo.features?.[0];
};

export const fetchCoastline = async () => {
    const response = await cacheFetch(
        import.meta.env.BASE_URL.replace(/\/?$/, "/") + "coastline50.geojson",
        "Fetching coastline data...",
        CacheType.PERMANENT_CACHE,
    );
    const data = await response.json();
    return data;
};

export const trainLineNodeFinder = async (node: string): Promise<number[]> => {
    const nodeId = node.split("/")[1];
    const tagQuery = `
[out:json];
node(${nodeId});
wr(bn);
out tags;
`;
    const tagData = await getOverpassData(tagQuery, "Finding train line...");
    const query = `
[out:json];
(
${tagData.elements
    .map((element: any) => {
        if (
            !element.tags.name &&
            !element.tags["name:en"] &&
            !element.tags.network
        )
            return "";
        let query = "";
        if (element.tags.name) query += `wr["name"="${element.tags.name}"];`;
        if (element.tags["name:en"])
            query += `wr["name:en"="${element.tags["name:en"]}"];`;
        if (element.tags["network"])
            query += `wr["network"="${element.tags["network"]}"];`;
        return query;
    })
    .join("\n")}
);
out geom;
`;
    const data = await getOverpassData(query, "Finding train lines...");
    const geoJSON = osmtogeojson(data);
    const nodes: number[] = [];
    geoJSON.features.forEach((feature: any) => {
        if (feature && feature.id && feature.id.startsWith("node")) {
            nodes.push(parseInt(feature.id.split("/")[1]));
        }
    });
    data.elements.forEach((element: any) => {
        if (element && element.type === "node") {
            nodes.push(element.id);
        } else if (element && element.type === "way") {
            nodes.push(...element.nodes);
        }
    });
    const uniqNodes = _.uniq(nodes);
    return uniqNodes;
};

export const findPlacesInZone = async (
    filter: string,
    loadingText?: string,
    searchType:
        | "node"
        | "way"
        | "relation"
        | "nwr"
        | "nw"
        | "wr"
        | "nr"
        | "area" = "nwr",
    outType: "center" | "geom" = "center",
    alternatives: string[] = [],
    timeoutDuration: number = 0,
) => {
    let query = "";
    const $polyGeoJSON = polyGeoJSON.get();
    if ($polyGeoJSON) {
        query = `
[out:json]${timeoutDuration != 0 ? `[timeout:${timeoutDuration}]` : ""};
(
${searchType}${filter}(poly:"${turf
            .getCoords($polyGeoJSON.features)
            .flatMap((polygon) => polygon.geometry.coordinates)
            .flat()
            .map((coord) => [coord[1], coord[0]].join(" "))
            .join(" ")}");
${
    alternatives.length > 0
        ? alternatives
              .map(
                  (alternative) =>
                      `${searchType}${alternative}(poly:"${turf
                          .getCoords($polyGeoJSON.features)
                          .flatMap((polygon) => polygon.geometry.coordinates)
                          .flat()
                          .map((coord) => [coord[1], coord[0]].join(" "))
                          .join(" ")}");`,
              )
              .join("\n")
        : ""
}
);
out ${outType};
`;
    } else {
        const primaryLocation = mapGeoLocation.get();
        const additionalLocations = additionalMapGeoLocations
            .get()
            .filter((entry) => entry.added)
            .map((entry) => entry.location);
        const allLocations = [primaryLocation, ...additionalLocations];
        const relationToAreaBlocks = allLocations
            .map((loc, idx) => {
                const regionVar = `.region${idx}`;
                return `relation(${loc.properties.osm_id});map_to_area->${regionVar};`;
            })
            .join("\n");
        const searchBlocks = allLocations
            .map((_, idx) => {
                const regionVar = `area.region${idx}`;
                const altQueries =
                    alternatives.length > 0
                        ? alternatives
                              .map(
                                  (alt) => `${searchType}${alt}(${regionVar});`,
                              )
                              .join("\n")
                        : "";
                return `
            ${searchType}${filter}(${regionVar});
            ${altQueries}
          `;
            })
            .join("\n");
        query = `
        [out:json]${timeoutDuration !== 0 ? `[timeout:${timeoutDuration}]` : ""};
        ${relationToAreaBlocks}
        (
        ${searchBlocks}
        );
        out ${outType};
        `;
    }
    const data = await getOverpassData(
        query,
        loadingText,
        CacheType.ZONE_CACHE,
    );
    const subtractedEntries = additionalMapGeoLocations
        .get()
        .filter((e) => !e.added);
    const subtractedPolygons = subtractedEntries.map((entry) => entry.location);
    if (subtractedPolygons.length > 0 && data && data.elements) {
        const turfPolys = await Promise.all(
            subtractedPolygons.map(
                async (location) =>
                    turf.combine(
                        await determineGeoJSON(
                            location.properties.osm_id.toString(),
                            location.properties.osm_type,
                        ),
                    ).features[0],
            ),
        );
        data.elements = data.elements.filter((el: any) => {
            const lon = el.center ? el.center.lon : el.lon;
            const lat = el.center ? el.center.lat : el.lat;
            if (typeof lon !== "number" || typeof lat !== "number")
                return false;
            const pt = turf.point([lon, lat]);
            return !turfPolys.some((poly) =>
                turf.booleanPointInPolygon(pt, poly as any),
            );
        });
    }
    return data;
};

export const findPlacesSpecificInZone = async (
    location: `${QuestionSpecificLocation}`,
) => {
    const locations = (
        await findPlacesInZone(
            location,
            `Finding ${
                location === '["brand:wikidata"="Q38076"]'
                    ? "McDonald's"
                    : "7-Elevens"
            }...`,
        )
    ).elements;
    return turf.featureCollection(
        locations.map((x: any) =>
            turf.point([
                x.center ? x.center.lon : x.lon,
                x.center ? x.center.lat : x.lat,
            ]),
        ),
    );
};

const MAX_NEAREST_RADIUS_MILES = 300;

export const nearestToQuestion = async (
    question: HomeGameMatchingQuestions | HomeGameMeasuringQuestions,
) => {
    let radius = 30;
    let instances: any = { features: [] };
    // Zonder grens liep dit eindeloos door als Overpass faalde (elk antwoord
    // leeg), en bleef de telefoon van de verstopper de rest van het spel laden.
    while (instances.features.length === 0) {
        if (radius > MAX_NEAREST_RADIUS_MILES) {
            throw new Error(`No ${question.type} found nearby`);
        }
        instances = await findTentacleLocations(
            {
                lat: question.lat,
                lng: question.lng,
                radius: radius,
                unit: "miles",
                locationType: question.type,
            },
            "Finding matching locations...",
        );
        radius += 30;
    }
    const questionPoint = turf.point([question.lng, question.lat]);
    return turf.nearestPoint(questionPoint, instances as any);
};

// Enough detail for street level, light enough for phones: every question
// and every redraw works on these coordinates.
const MAX_BOUNDARY_COORDS = 5000;
// Bump to discard playing areas cached by an older algorithm.
const BOUNDARY_CACHE_VERSION = 4;

const simplifyIfLarge = <T extends GeoJSON>(geo: T): T => {
    if (turf.coordAll(geo as any).length <= MAX_BOUNDARY_COORDS) return geo;
    // Start at ~10 m and coarsen until it fits (at most ~320 m).
    let simplified = geo;
    for (let tolerance = 0.0001; tolerance <= 0.0032; tolerance *= 2) {
        simplified = turf.simplify(geo as any, {
            tolerance,
            highQuality: true,
            mutate: false,
        }) as T;
        if (turf.coordAll(simplified as any).length <= MAX_BOUNDARY_COORDS) {
            break;
        }
    }
    return simplified;
};

/** Parts further than this from a region's main land are left out. */
const OVERSEAS_KM = 1000;

/**
 * Countries in OpenStreetMap often include overseas territories (the
 * Netherlands includes Bonaire, Sint Eustatius and Saba; France its overseas
 * departments). Keep only the parts within OVERSEAS_KM of the largest part.
 * A territory picked on its own is its own largest part, so it stays.
 */
export const dropOverseasParts = <T extends Feature<Polygon | MultiPolygon>>(
    feature: T,
): T => {
    if (feature.geometry?.type !== "MultiPolygon") return feature;
    const parts = feature.geometry.coordinates.map((coords) =>
        turf.polygon(coords),
    );
    if (parts.length < 2) return feature;
    const main = parts.reduce((a, b) => (turf.area(b) > turf.area(a) ? b : a));
    const mainBox = turf.bboxPolygon(turf.bbox(main));
    const kept = parts.filter(
        (part) =>
            part === main ||
            turf.booleanIntersects(part, mainBox) ||
            turf.pointToPolygonDistance(turf.centroid(part), mainBox, {
                units: "kilometers",
            }) <= OVERSEAS_KM,
    );
    if (kept.length === parts.length) return feature;
    return {
        ...feature,
        geometry: {
            type: "MultiPolygon",
            coordinates: kept.map((part) => part.geometry.coordinates),
        },
    };
};

const boundaryCacheUrl = (key: string) =>
    new URL(
        `/__boundary-cache__/v${BOUNDARY_CACHE_VERSION}/${encodeURIComponent(key)}`,
        location.origin,
    ).toString();

const computeMapBoundaries = async () => {
    const mapGeoDatum = await Promise.all(
        [
            {
                location: mapGeoLocation.get(),
                added: true,
                base: true,
            },
            ...additionalMapGeoLocations.get(),
        ].map(async (location) => ({
            added: location.added,
            // Not simplified here: simplifying neighbouring regions separately
            // makes their shared border drift apart and leaves gaps in the union.
            data: await determineGeoJSON(
                location.location.properties.osm_id.toString(),
                location.location.properties.osm_type,
            ),
        })),
    );

    let mapGeoData = turf.featureCollection([
        safeUnion(
            turf.featureCollection(
                mapGeoDatum
                    .filter((x) => x.added)
                    .flatMap((x) => x.data.features)
                    .map((feature: any) => dropOverseasParts(feature)),
            ) as any,
        ),
    ]);

    const differences = mapGeoDatum.filter((x) => !x.added).map((x) => x.data);

    if (differences.length > 0) {
        mapGeoData = turf.featureCollection([
            turf.difference(
                turf.featureCollection([
                    mapGeoData.features[0],
                    ...differences.flatMap((x) => x.features),
                ]),
            )!,
        ]);
    }

    return turf.combine(
        simplifyIfLarge(mapGeoData),
    ) as FeatureCollection<MultiPolygon>;
};

/**
 * Builds the playing area from the selected regions. The result is cached
 * (keyed on the selected regions) so reloading the page doesn't have to redo
 * the union/simplify work.
 */
export const determineMapBoundaries = async () => {
    const key = JSON.stringify([
        [
            mapGeoLocation.get().properties.osm_type,
            mapGeoLocation.get().properties.osm_id,
        ],
        ...additionalMapGeoLocations
            .get()
            .map((x) => [
                x.location.properties.osm_type,
                x.location.properties.osm_id,
                x.added,
            ]),
    ]);

    let cache: Cache | null = null;
    try {
        cache = await determineCache(CacheType.PERMANENT_CACHE);
        const cached = await cache.match(boundaryCacheUrl(key));
        if (cached?.ok) {
            return (await cached.json()) as FeatureCollection<MultiPolygon>;
        }
    } catch (e) {
        console.log(e); // Probably a caches not supported error
    }

    const result = await computeMapBoundaries();

    if (cache && result.features.length > 0) {
        try {
            await cache.put(
                boundaryCacheUrl(key),
                new Response(JSON.stringify(result), {
                    headers: { "Content-Type": "application/json" },
                }),
            );
        } catch (e) {
            console.log(e);
        }
    }

    return result;
};
