// "Verstoppen volgens de dienstregeling": de verstopper kan zich alleen
// vastzetten op een halte die hij vanaf zijn startplek binnen de verstoptijd
// (of de move-tijd) met lopen en openbaar vervoer kan halen.
import { distanceMeters } from "./endgame.ts";
import type { Game } from "./game-state.ts";

export type ReachContext = {
    from: { lat: number; lng: number };
    /** Vertrektijd (ms). */
    at: number;
    /** Tijdsbudget in minuten. */
    minutes: number;
};

/** Halte die in de reisplanner bereikt wordt (uitvoer van `reach`). */
export type ReachedStop = {
    name: string;
    lat: number;
    lon: number;
    minutes: number;
};

/** Hoe ver (m) de gekozen halte van een bereikbare halte mag liggen: dezelfde halte, andere paal. */
export const REACH_TOLERANCE_M = 150;

/**
 * Van waar en wanneer rekent de reisplanner? Null als de regel uit staat of
 * als de startplek nog niet bekend is (dan staat `missingStart` aan).
 */
export const reachContext = (
    game: Game,
): { context: ReachContext | null; missingStart: boolean } => {
    const round = game.round;
    if (!game.options.hidingReach || !round)
        return { context: null, missingStart: false };
    // Na een move-kaart: vanaf de halte waar je vandaan ging, binnen de move-tijd.
    const move = round.moves.at(-1);
    if (move) {
        const from = move.from ?? round.hiderStart;
        if (!from) return { context: null, missingStart: true };
        return {
            context: {
                from: { lat: from.lat, lng: from.lng },
                at: move.at,
                minutes: Math.max(1, (move.endsAt - move.at) / 60_000),
            },
            missingStart: false,
        };
    }
    if (!round.hiderStart) return { context: null, missingStart: true };
    return {
        context: {
            from: round.hiderStart,
            at: round.startedAt,
            minutes: Math.max(
                1,
                (round.hidingEndsAt - round.startedAt) / 60_000,
            ),
        },
        missingStart: false,
    };
};

/** Ligt de gekozen plek bij een bereikbare halte? */
export const isReachable = (
    stops: ReachedStop[],
    target: { lat: number; lng: number },
    toleranceM = REACH_TOLERANCE_M,
) =>
    stops.some(
        (s) => distanceMeters({ lat: s.lat, lng: s.lon }, target) <= toleranceM,
    );

/**
 * Soorten vervoer (bitmasker zoals in de reisplanner: 1 tram, 2 metro, 4 trein,
 * 8 bus, 16 veer) die horen bij de haltesoorten die in de lobby zijn gekozen.
 * Onbekende filters tellen niet mee; zonder herkenbare keuze mag alles.
 */
export const modesFromStopFilters = (filters: string[]): number => {
    let modes = 0;
    for (const f of filters) {
        if (f.includes("subway=yes")) modes |= 2;
        else if (f.includes("railway=station")) modes |= 2 | 4;
        else if (f.includes("railway=halt") || f.includes("railway=stop"))
            modes |= 4;
        else if (f.includes("railway=tram_stop")) modes |= 1;
        else if (f.includes("highway=bus_stop")) modes |= 8;
        else if (f.includes("ferry_terminal")) modes |= 16;
    }
    return modes || 31;
};
