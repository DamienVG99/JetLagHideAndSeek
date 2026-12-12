// Het vragenmenu: vaste vragen per categorie uit rules.json (beheerpagina).
// Een tik voegt de vraag met de ingestelde waarden toe op het midden van de kaart.
import * as turf from "@turf/turf";

import { t } from "@/i18n";
import { addQuestion, leafletMapContext } from "@/lib/context";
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
    radius: ({ radius: number; unit: Unit } & Sizes)[];
    thermometer: ({ distance: number; unit: Unit } & Sizes)[];
    tentacles: ({ locationType: string; radius: number; unit: Unit } & Sizes)[];
    matching: ({ type: string } & Sizes)[];
    measuring: ({ type: string } & Sizes)[];
    photo: ({
        id: string;
        text: string;
        answerMinutes?: number | Record<GameSize, number>;
    } & Sizes)[];
    customPhoto: boolean;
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
            return distanceLabel(preset.radius, preset.unit);
        case "thermometer":
            return distanceLabel(preset.distance, preset.unit);
        case "tentacles": {
            const name = MENU_TYPES.tentacles()[preset.locationType];
            return `${name ? t(name) : preset.locationType} · ${distanceLabel(preset.radius, preset.unit)}`;
        }
        case "matching":
        case "measuring": {
            const name = MENU_TYPES[category]()[preset.type];
            return name ? t(name) : preset.type;
        }
    }
};

/** Soort + waarde, zelfde notatie als de server (`questionSubject`). */
export const presetSubject = (category: MapMenuCategory, preset: any) => {
    switch (category) {
        case "radius":
            return `radius:${preset.radius}${preset.unit}`;
        case "tentacles":
            return `tentacles:${preset.locationType}:${preset.radius}${preset.unit}`;
        case "matching":
        case "measuring":
            return `${category}:${preset.type}`;
        default:
            return null;
    }
};

/** Voeg een vaste vraag toe op het midden van de kaart; false zonder kaart. */
export const addPresetQuestion = (category: MapMenuCategory, preset: any) => {
    const map = leafletMapContext.get();
    if (!map) return false;
    const { lat, lng } = map.getCenter();
    switch (category) {
        case "radius":
            addQuestion({
                id: "radius",
                data: { lat, lng, radius: preset.radius, unit: preset.unit },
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
                data: { lat, lng, type: preset.type } as any,
            });
            break;
    }
    return true;
};
