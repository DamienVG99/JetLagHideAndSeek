// Het vragenmenu: vaste vragen per categorie uit rules.json (beheerpagina).
// Een tik voegt de vraag met de ingestelde waarden toe op het midden van de kaart.
import * as turf from "@turf/turf";

import { t } from "@/i18n";
import { addQuestion, leafletMapContext } from "@/lib/context";
import { questionStart } from "@/lib/game";
import {
    determineUnionizedStrings,
    matchingQuestionSchema,
    measuringQuestionSchema,
    tentacleQuestionSchema,
} from "@/maps/schema";

import type { GameSize } from "./game-types";

type Unit = "miles" | "kilometers" | "meters";
type Sizes = { sizes?: GameSize[] };

export type QuestionMenu = {
    /** `free`: vrije keuze, de zoekers stellen de straal zelf in. */
    radius: (({ radius: number; unit: Unit } | { free: true }) & Sizes)[];
    thermometer: ({ distance: number; unit: Unit } & Sizes)[];
    tentacles: ({ locationType: string; radius: number; unit: Unit } & Sizes)[];
    matching: ({
        type: string;
        adminLevel?: number;
        precision?: number;
    } & Sizes)[];
    measuring: ({ type: string; adminLevel?: number } & Sizes)[];
    photo: ({
        id: string;
        text: string;
        answerMinutes?: number | Record<GameSize, number>;
        proof?: "photo" | "video" | "photo-or-video";
        count?: number;
    } & Sizes)[];
    customPhoto: boolean;
    /** Expert mode: leeg = alle soorten weer-vragen. */
    weather?: ({ metric: string } & Sizes)[];
};

/** Categorieën met kaartvragen in het menu (foto staat apart). */
export const MAP_MENU_CATEGORIES = [
    "radius",
    "thermometer",
    "tentacles",
    "matching",
    "measuring",
] as const;
export type MapMenuCategory = (typeof MAP_MENU_CATEGORIES)[number];
export type MenuPreset = QuestionMenu[MapMenuCategory][number];

/** Waarde → naam (Engelse brontekst) van de soorten in een vraagschema. */
const typesOf = (union: any, field: string, skip: string[] = []) =>
    Object.fromEntries(
        (union.options as any[])
            .flatMap((option) => determineUnionizedStrings(option.shape[field]))
            .map((x: any) => [x._def.value as string, x.description ?? ""])
            .filter(([value]) => !skip.includes(value)),
    ) as Record<string, string>;

/** Soorten die in het menu kunnen (eigen gebieden/punten niet: die teken je zelf). */
export const MENU_TYPES = {
    matching: () =>
        typesOf(matchingQuestionSchema, "type", [
            "custom-zone",
            "custom-points",
        ]),
    measuring: () =>
        typesOf(measuringQuestionSchema, "type", ["custom-measure"]),
    tentacles: () =>
        typesOf(tentacleQuestionSchema, "locationType", ["custom"]),
};

/** Soorten met een bestuurlijk niveau (OSM admin_level). */
export const ADMIN_LEVEL_TYPES = ["zone", "letter-zone", "admin-measure"];
export const ADMIN_LEVELS = [2, 3, 4, 5, 6, 7, 8, 9, 10] as const;
/** Standaardniveau in de kaart-app als er geen gekozen is. */
const defaultAdminLevel = (type: string) =>
    type === "admin-measure" ? undefined : 3;

const UNIT_SHORT: Record<Unit, string> = {
    kilometers: "km",
    meters: "m",
    miles: "mi",
};
export const distanceLabel = (value: number, unit: Unit) =>
    `${value.toLocaleString()} ${UNIT_SHORT[unit] ?? unit}`;

/** Naam van een vaste vraag zoals de knop hem toont. */
export const presetLabel = (category: MapMenuCategory, preset: any) => {
    switch (category) {
        case "radius":
            return preset.free
                ? t("Free choice")
                : distanceLabel(preset.radius, preset.unit);
        case "thermometer":
            return distanceLabel(preset.distance, preset.unit);
        case "tentacles": {
            const name = MENU_TYPES.tentacles()[preset.locationType];
            return `${name ? t(name) : preset.locationType} · ${distanceLabel(preset.radius, preset.unit)}`;
        }
        case "matching":
        case "measuring": {
            const name = MENU_TYPES[category]()[preset.type];
            const label = name ? t(name) : preset.type;
            return preset.adminLevel
                ? `${label} · ${t("level {n}", { n: preset.adminLevel })}`
                : label;
        }
    }
};

/** Soort + waarde, zelfde notatie als de server (`questionSubject`). */
export const presetSubject = (category: MapMenuCategory, preset: any) => {
    switch (category) {
        case "radius":
            return preset.free ? null : `radius:${preset.radius}${preset.unit}`;
        case "tentacles":
            return `tentacles:${preset.locationType}:${preset.radius}${preset.unit}`;
        case "matching":
        case "measuring": {
            const level = ADMIN_LEVEL_TYPES.includes(preset.type)
                ? (preset.adminLevel ?? defaultAdminLevel(preset.type))
                : undefined;
            return level !== undefined
                ? `${category}:${preset.type}:${level}`
                : `${category}:${preset.type}`;
        }
        default:
            return null;
    }
};

/** Voeg een vaste vraag toe op je huidige locatie; false zonder kaart. */
export const addPresetQuestion = async (
    category: MapMenuCategory,
    preset: any,
) => {
    const map = leafletMapContext.get();
    if (!map) return false;
    // Thermometer: eigen start/eind-werkwijze, vanaf het midden van de kaart.
    // De rest begint op je huidige locatie.
    const start =
        category === "thermometer"
            ? map.getCenter()
            : await questionStart().then((x) => x ?? map.getCenter());
    const { lat, lng } = start;
    switch (category) {
        case "radius":
            addQuestion({
                id: "radius",
                // Vrije keuze: standaardstraal, de zoekers passen hem aan.
                data: preset.free
                    ? { lat, lng }
                    : { lat, lng, radius: preset.radius, unit: preset.unit },
            });
            break;
        case "thermometer": {
            // Punt B ligt op de ingestelde afstand oostwaarts; de zoekers
            // slepen de punten daarna naar hun echte begin en eind.
            const b = turf.destination([lng, lat], preset.distance, 90, {
                units: preset.unit,
            });
            addQuestion({
                id: "thermometer",
                data: {
                    latA: lat,
                    lngA: lng,
                    latB: b.geometry.coordinates[1],
                    lngB: b.geometry.coordinates[0],
                    travelKm: turf.convertLength(
                        preset.distance,
                        preset.unit,
                        "kilometers",
                    ),
                },
            });
            break;
        }
        case "tentacles":
            addQuestion({
                id: "tentacles",
                data: {
                    lat,
                    lng,
                    locationType: preset.locationType,
                    radius: preset.radius,
                    unit: preset.unit,
                } as any,
            });
            break;
        case "matching":
        case "measuring":
            addQuestion({
                id: category,
                data: {
                    lat,
                    lng,
                    type: preset.type,
                    ...(preset.precision !== undefined
                        ? { precision: preset.precision }
                        : {}),
                    ...(preset.adminLevel &&
                    ADMIN_LEVEL_TYPES.includes(preset.type)
                        ? { cat: { adminLevel: preset.adminLevel } }
                        : {}),
                } as any,
            });
            break;
    }
    return true;
};
