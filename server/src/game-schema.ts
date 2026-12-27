// Welke acties een speler kan sturen (en hoe ze eruit moeten zien).
import { z } from "zod";

import { GAME_SIZES, WEATHER_METRICS, hidingZoneSchema } from "./content.ts";
import { STOP_FILTERS, VEHICLE_MODES } from "./game-state.ts";

const point = z.object({
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180),
});

/** Momentopname van het weer over het speelgebied: [lat, lng, waarde]. */
const weatherGrid = z
    .array(
        z.tuple([
            z.number().finite(),
            z.number().finite(),
            z.number().finite(),
        ]),
    )
    .min(4)
    .max(400);
const weatherValues = z.record(z.enum(WEATHER_METRICS), z.number().finite());
const name = z.string().trim().min(1).max(40);
const MAX_JSON_BYTES = 1_000_000;
const json = z
    .unknown()
    .refine(
        (v) => JSON.stringify(v ?? null).length <= MAX_JSON_BYTES,
        "te groot",
    );

export const actionSchema = z.discriminatedUnion("type", [
    z.object({ type: z.literal("rename-self"), name }),
    z.object({ type: z.literal("create-team"), name }),
    z.object({ type: z.literal("rename-team"), teamId: z.string(), name }),
    z.object({ type: z.literal("delete-team"), teamId: z.string() }),
    z.object({
        type: z.literal("join-team"),
        teamId: z.string().nullable(),
    }),
    z.object({
        type: z.literal("move-player"),
        playerId: z.string(),
        teamId: z.string().nullable(),
    }),
    z.object({ type: z.literal("remove-player"), playerId: z.string() }),
    z.object({ type: z.literal("make-host"), playerId: z.string() }),
    z.object({
        type: z.literal("set-hider-team"),
        teamId: z.string().nullable(),
    }),
    z.object({ type: z.literal("start") }),
    z.object({ type: z.literal("set-size"), size: z.enum(GAME_SIZES) }),
    z.object({
        type: z.literal("set-expansion"),
        expansion: z.string(),
        enabled: z.boolean(),
    }),
    z.object({ type: z.literal("end-hiding") }),
    z.object({ type: z.literal("back-to-lobby") }),
    z.object({ type: z.literal("set-map"), map: json }),
    z.object({
        type: z.literal("set-questions"),
        questions: z.array(z.unknown()).max(500).and(json),
    }),
    z.object({ type: z.literal("ask-question"), key: z.number() }),
    z.object({
        type: z.literal("ask-photo"),
        /** Waar de foto van moet zijn (vrije tekst). */
        text: z.string().trim().min(1).max(200).optional(),
        /** Of: de id van een vooraf ingestelde foto-vraag uit rules.json. */
        question: z.string().max(60).optional(),
    }),
    z.object({
        type: z.literal("ask-weather"),
        metric: z.enum(WEATHER_METRICS),
        /** Weerwaarden op de plek van de zoekers (automatisch opgehaald). */
        values: weatherValues.optional(),
        grid: weatherGrid.optional(),
        /** Waar de zoekers waren toen ze vroegen: [lat, lng]. */
        at: z.tuple([z.number().finite(), z.number().finite()]).optional(),
    }),
    z.object({ type: z.literal("cannot-answer"), key: z.number() }),
    z.object({
        type: z.literal("answer-weather"),
        key: z.number(),
        /** Alleen nodig als de waarden ontbreken of gelijk zijn. */
        answer: z.enum(["higher", "lower"]).optional(),
        /** Weerwaarden op de plek van de verstoppers (automatisch opgehaald). */
        values: weatherValues.optional(),
        /** Valt de verstopper in de zone van de momentopname? Zo niet: geen zone tekenen. */
        zoneOk: z.boolean().optional(),
    }),
    z.object({
        type: z.literal("answer-question"),
        key: z.number(),
        answer: json,
    }),
    z.object({
        type: z.literal("keep-cards"),
        cards: z.array(z.string()).max(50),
    }),
    z.object({ type: z.literal("discard-card"), card: z.string() }),
    z.object({ type: z.literal("claim-found") }),
    z.object({
        type: z.literal("confirm-found"),
        /** Waar de verstoppers zaten (voor de tijdlijn op de kaart). */
        location: point.optional(),
    }),
    z.object({
        type: z.literal("set-hider-start"),
        /** Waar het verstopteam begint (voor "verstoppen volgens de dienstregeling"). */
        lat: z.number().min(-90).max(90),
        lng: z.number().min(-180).max(180),
    }),
    z.object({
        type: z.literal("set-hider-stop"),
        /** Waar de verstopper nu is: de halte moet binnen het verstopgebied liggen. */
        from: point,
        lat: z.number().min(-90).max(90),
        lng: z.number().min(-180).max(180),
        name: z.string().trim().min(1).max(120),
    }),
    z.object({
        type: z.literal("set-hiding-zone"),
        /** null = terug naar de standaard uit rules.json. */
        zone: hidingZoneSchema.nullable(),
    }),
    z.object({
        type: z.literal("set-option"),
        option: z.enum([
            "shareLocations",
            "chat",
            "thermometerKeepStart",
            "hidingReach",
        ]),
        value: z.boolean(),
    }),
    z.object({
        type: z.literal("set-vehicles"),
        mode: z.enum(VEHICLE_MODES),
    }),
    z.object({
        type: z.literal("set-stop-filters"),
        filters: z.array(z.enum(STOP_FILTERS)).min(1).max(STOP_FILTERS.length),
    }),
    z.object({
        type: z.literal("send-message"),
        text: z.string().trim().min(1).max(500),
        to: z.enum(["all", "team"]),
    }),
    z.object({ type: z.literal("reject-found") }),
    z.object({
        type: z.literal("next-round"),
        hiderTeamId: z.string().optional(),
    }),
    z.object({
        type: z.literal("play-card"),
        card: z.string(),
        /** Kaarten die als kosten of voor "weggooien en trekken" weggaan. */
        discard: z.array(z.string()).max(20).default([]),
        /** Curse: kaarten die als casting cost weggaan ("gooi kaarten weg"). */
        castingDiscard: z.array(z.string()).max(20).default([]),
        /** Curse: de verstoppers bevestigen dat de voorwaarde voor de zoekers klopt. */
        confirmed: z.boolean().default(false),
        /** Curse "vragen uitsluiten": de gekozen vragen (onderwerpen). */
        excluded: z.array(z.string().min(1).max(100)).max(10).default([]),
        /** Doelkaart voor "dupliceren". */
        target: z.string().optional(),
        /**
         * Time trap: de halte waar de val komt, en waar de verstopper nu is
         * (de halte moet binnen het verstopgebied liggen).
         */
        station: z
            .object({
                lat: z.number().min(-90).max(90),
                lng: z.number().min(-180).max(180),
                name: z.string().trim().min(1).max(120),
                from: point,
            })
            .optional(),
        /** Nieuwe vraag bij "willekeurige vraag". */
        question: json.optional(),
        /** Expert-curse: de gekozen vraagcategorie (beloningswijziging). */
        category: z.string().max(40).optional(),
        /** Expert-curse met een geheime vraag: de gekozen vraag (onderwerp). */
        secret: z.string().max(100).optional(),
    }),
    /** Casting cost zonder bewijs: de verstoppers melden dat de opdracht gedaan is. */
    /** Expert-curses: dobbelen na een antwoord, voorwaarde afhandelen, trekken per halte. */
    z.object({ type: z.literal("gamble-roll") }),
    z.object({
        type: z.literal("curse-resolve"),
        curseId: z.string(),
        success: z.boolean(),
    }),
    z.object({ type: z.literal("curse-station"), curseId: z.string() }),
    z.object({ type: z.literal("curse-pay"), curseId: z.string() }),
    z.object({ type: z.literal("curse-done"), curseId: z.string() }),
    z.object({ type: z.literal("confirm-curse"), curseId: z.string() }),
    z.object({ type: z.literal("reject-curse"), curseId: z.string() }),
    z.object({ type: z.literal("curse-penalty"), curseId: z.string() }),
    /** Een verstopper meldt dat de zoekers een time trap gepasseerd zijn (als de GPS het miste). */
    z.object({ type: z.literal("time-trap-trigger"), trapId: z.string() }),
    /** Zoekers: deze time trap ging onterecht af. */
    z.object({ type: z.literal("time-trap-dispute"), trapId: z.string() }),
    /** Verstoppers: de melding van de zoekers klopt niet, de val blijft afgegaan. */
    z.object({ type: z.literal("time-trap-reject"), trapId: z.string() }),
    /** Verstoppers: draai een afgegane time trap terug (de val ligt weer klaar). */
    z.object({ type: z.literal("time-trap-revert"), trapId: z.string() }),
]);
export type Action = z.infer<typeof actionSchema>;

export const playerName = name;
