// Types en vaste waarden van de spelstand.
import { randomInt } from "node:crypto";

import type { z } from "zod";

import type { Content, GameSize, hidingZoneSchema } from "./content.ts";
import type { GameContent, Round, RoundResult } from "./round.ts";

export type Player = { id: string; name: string; teamId: string | null };
export type Team = { id: string; name: string };

export type Game = {
    code: string;
    createdAt: number;
    updatedAt: number;
    /** Telt op bij elke wijziging. */
    version: number;
    status: "lobby" | "playing";
    hostId: string;
    players: Player[];
    teams: Team[];
    hiderTeamId: string | null;
    /** Speelgroep (code) waar dit spel bij hoort, voor de eindstand. */
    groupCode: string | null;
    /** Spelgrootte (als rules.json groottes kent). */
    size: GameSize | null;
    /** Uitbreidingen die uit staan (de rest doet mee). */
    disabledExpansions: string[];
    /** Speelgebied zoals de kaart-app het opslaat (regio's of polygoon). */
    map: unknown;
    /** Vragen zoals de kaart-app ze opslaat. */
    questions: unknown[];
    /** Kaarten en regels vanaf de start van het spel. */
    content: GameContent | null;
    round: Round | null;
    results: RoundResult[];
    options: GameOptions;
    messages: Message[];
};

/**
 * Soorten haltes die meetellen voor verstopgebieden (OSM-filters, dezelfde
 * als in de zijbalk van de kaart-app). Alleen deze mogen: ze komen in
 * Overpass-zoekopdrachten terecht.
 */
export const STOP_FILTERS = [
    "[railway=station]",
    "[railway=halt]",
    "[railway=stop]",
    "[railway=tram_stop]",
    "[highway=bus_stop]",
    "[amenity=ferry_terminal]",
    "[public_transport=platform][platform=ferry]",
    "[railway=funicular]",
    "[aerialway=station]",
    "[railway=station][subway!=yes]",
    "[railway=station][subway=yes]",
    "[railway=station][light_rail=yes]",
    "[railway=halt][light_rail=yes]",
] as const;

export type GameOptions = {
    /** Teamgenoten zien elkaars live positie. */
    shareLocations: boolean;
    /** Berichten tussen spelers. */
    chat: boolean;
    /**
     * Randomize op een thermometer: de zoekers houden hun startpunt en
     * lopen een andere afstand (anders beginnen ze opnieuw met "Start hier").
     */
    thermometerKeepStart: boolean;
    /** Welke haltes verstopgebieden zijn (en waar de verstopper vaststaat). */
    stopFilters: string[];
    /**
     * Straal van het verstopgebied, gekozen bij het aanmaken van het spel.
     * null = de standaard uit rules.json.
     */
    hidingZone: HidingZone | null;
    /**
     * Voertuigen (trein, bus, tram...) op de kaart: "live" uit de realtime-feed,
     * "simulated" volgens de dienstregeling, of niet.
     */
    vehicles: VehicleMode;
    /**
     * Verstoppen volgens de dienstregeling: de verstopper kan zich alleen
     * vastzetten op een halte die hij vanaf zijn startplek binnen de
     * verstoptijd met het openbaar vervoer kan halen.
     */
    hidingReach: boolean;
};
export const VEHICLE_MODES = ["off", "live", "simulated"] as const;
export type VehicleMode = (typeof VEHICLE_MODES)[number];
export type HidingZone = z.infer<typeof hidingZoneSchema>;
/** Bovengrens zodat een tikfout (bijv. 500 mijl) het spel niet onspeelbaar maakt. */
export const DEFAULT_OPTIONS: GameOptions = {
    shareLocations: false,
    chat: true,
    thermometerKeepStart: false,
    stopFilters: [
        "[railway=station]",
        "[railway=halt]",
        "[railway=tram_stop]",
        "[highway=bus_stop]",
    ],
    hidingZone: null,
    vehicles: "off",
    hidingReach: false,
};

export type Message = {
    id: string;
    at: number;
    from: string;
    /** "team": alleen het eigen team van de afzender. */
    to: "all" | "team";
    teamId: string | null;
    text: string;
};
/** Wat applyAction van de server nodig heeft. */
export type ActionContext = { content?: Content; now?: number };

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const newGameCode = () =>
    Array.from(
        { length: 6 },
        () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)],
    ).join("");
export const normalizeCode = (code: string) =>
    code.toUpperCase().replace(/[^A-Z0-9]/g, "");

/** Wat een actie-module krijgt: de tijd (altijd) en de kaarten/regels. */
export type ActionEnv = { content?: Content; now: number };
