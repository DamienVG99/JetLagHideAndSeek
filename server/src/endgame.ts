// Endgame: begint zodra een zoeker binnen het verstopgebied komt (straal rond
// de vastgezette halte van de verstoppers) en stopt zodra alle zoekers er weer
// buiten zijn. De server kent alleen de laatste positie die de telefoons van
// de zoekers meesturen; oude of ontbrekende posities tellen als "buiten".
import { UNIT_METERS } from "./actions/lobby.ts";
import { touch } from "./game-helpers.ts";
import type { Game } from "./game-state.ts";
import { cardIdOf, isSeeking, log, triggerTrap } from "./round.ts";

/** Posities ouder dan dit tellen niet mee. */
export const POSITION_MAX_AGE = 5 * 60_000;

export type Fix = {
    lat: number;
    lng: number;
    at: number;
    /** Snelheid (km/u) volgens de vorige positie, als die recent genoeg was. */
    speedKmh?: number;
};

/** Hoe oud de vorige positie mag zijn om er een snelheid uit te rekenen. */
const SPEED_MAX_GAP_MS = 60_000;

/** Nieuwe positie, met de snelheid sinds de vorige (lopen of vervoer?). */
export const withSpeed = (
    previous: Fix | undefined,
    next: { lat: number; lng: number; at: number },
): Fix => {
    const seconds = previous ? (next.at - previous.at) / 1000 : 0;
    if (!previous || seconds <= 0 || seconds * 1000 > SPEED_MAX_GAP_MS) {
        return next;
    }
    const kmh = (distanceMeters(previous, next) / seconds) * 3.6;
    return { ...next, speedKmh: Math.round(kmh * 10) / 10 };
};

/** Afstand in meters (haversine). */
export const distanceMeters = (
    a: { lat: number; lng: number },
    b: { lat: number; lng: number },
) => {
    const rad = Math.PI / 180;
    const dLat = (b.lat - a.lat) * rad;
    const dLng = (b.lng - a.lng) * rad;
    const h =
        Math.sin(dLat / 2) ** 2 +
        Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
    return 2 * 6_371_000 * Math.asin(Math.sqrt(h));
};

/** Straal van het verstopgebied in meters, of null als die niet bekend is. */
export const zoneMeters = (game: Game) => {
    const zone = game.options.hidingZone ?? game.content?.rules.hidingZone;
    return zone ? zone.radius * UNIT_METERS[zone.unit] : null;
};

/** Is er nu een zoeker met een recente positie binnen het verstopgebied? */
export const seekerInZone = (
    game: Game,
    positions: Map<string, Fix> | undefined,
    now: number,
) => {
    const round = game.round;
    const radius = zoneMeters(game);
    const stop = round?.hiderStop;
    if (!round || !stop || radius === null || !positions) return false;
    return game.players.some((p) => {
        if (!p.teamId || p.teamId === round.hiderTeamId) return false;
        const fix = positions.get(p.id);
        return (
            !!fix &&
            now - fix.at < POSITION_MAX_AGE &&
            distanceMeters(fix, stop) <= radius
        );
    });
};

/**
 * Zet de endgame aan of uit volgens de posities van de zoekers. Geeft null als
 * er niets verandert.
 */
export const updateEndgame = (
    game: Game,
    positions: Map<string, Fix> | undefined,
    now: number,
): Game | null => {
    const round = game.round;
    if (
        game.status !== "playing" ||
        !round ||
        round.endedAt !== null ||
        !isSeeking(round, now)
    ) {
        return null;
    }
    const inside = seekerInZone(game, positions, now);
    // Expert mode: de endgame stopt pas als de zoekers lang genoeg buiten zijn.
    const leaveAfter = game.content?.expert
        ? game.content.rules.expert?.endgame?.leaveAfterMinutes
        : undefined;
    if (leaveAfter && round.endgameAt !== null) {
        if (inside) {
            return round.endgameOutsideAt === null
                ? null
                : touch({
                      ...game,
                      round: { ...round, endgameOutsideAt: null },
                  });
        }
        if (round.endgameOutsideAt === null) {
            return touch({
                ...game,
                round: { ...round, endgameOutsideAt: now },
            });
        }
        if (now - round.endgameOutsideAt < leaveAfter * 60_000) return null;
    }
    if (inside === (round.endgameAt !== null)) return null;
    return touch({
        ...game,
        round: log(
            {
                ...round,
                endgameAt: inside ? now : null,
                endgameOutsideAt: null,
            },
            { at: now, by: null, kind: inside ? "endgame" : "endgame-end" },
        ),
    });
};

export type VisiblePosition = Fix & { playerId: string; seeker?: true };

/**
 * Welke posities een speler op de kaart ziet:
 * - teamgenoten, als live delen aan staat (alleen recente posities);
 * - voor het verstopteam ook altijd de zoekers, tijdens de ronde. Daarvan de
 *   laatst bekende positie uit deze ronde, ook als die ouder is (de app toont
 *   hoe oud). Zoekers zien nooit iets van de verstoppers.
 */
export const visiblePositions = (
    game: Game,
    viewerId: string,
    known: Map<string, Fix> | undefined,
    now: number,
): VisiblePosition[] => {
    const me = game.players.find((p) => p.id === viewerId);
    if (!me?.teamId || !known) return [];
    const result: VisiblePosition[] = [];
    if (game.options.shareLocations) {
        for (const p of game.players) {
            if (p.teamId !== me.teamId || p.id === me.id) continue;
            const fix = known.get(p.id);
            if (fix && now - fix.at < POSITION_MAX_AGE) {
                result.push({ playerId: p.id, ...fix });
            }
        }
    }
    const round = game.round;
    if (
        game.status === "playing" &&
        round &&
        round.endedAt === null &&
        me.teamId === round.hiderTeamId
    ) {
        for (const p of game.players) {
            if (!p.teamId || p.teamId === round.hiderTeamId) continue;
            const fix = known.get(p.id);
            if (fix && fix.at >= round.startedAt) {
                result.push({ playerId: p.id, ...fix, seeker: true });
            }
        }
    }
    return result;
};

/**
 * Time traps die afgaan: een zoeker met een recente positie binnen de straal
 * van de halte "passeert" haar. Geeft null als er niets afgaat.
 */
export const updateTimeTraps = (
    game: Game,
    positions: Map<string, Fix> | undefined,
    now: number,
): Game | null => {
    const round = game.round;
    if (
        game.status !== "playing" ||
        !round ||
        round.endedAt !== null ||
        !isSeeking(round, now) ||
        !positions ||
        !round.timeTraps.some((t) => t.triggeredAt === null)
    ) {
        return null;
    }
    const seekers = game.players.filter(
        (p) => p.teamId && p.teamId !== round.hiderTeamId,
    );
    let next = round;
    for (const trap of round.timeTraps) {
        if (trap.triggeredAt !== null) continue;
        if (trap.pausedUntil && now < trap.pausedUntil) continue;
        const card = game.content?.cards.find(
            (c) => c.id === cardIdOf(trap.card),
        );
        if (card?.effect.kind !== "time-trap") continue;
        const radius = card.effect.triggerRadiusMeters;
        // Lopen langs een halte telt niet: een zoeker moet met vervoer
        // (snel genoeg) voorbijkomen.
        const minSpeed = card.effect.minSpeedKmh;
        const passed = seekers.some((p) => {
            const fix = positions.get(p.id);
            return (
                !!fix &&
                now - fix.at < POSITION_MAX_AGE &&
                distanceMeters(fix, trap) <= radius &&
                (minSpeed === 0 || (fix.speedKmh ?? 0) >= minSpeed)
            );
        });
        if (passed) next = triggerTrap(game, next, trap.id, now, null);
    }
    return next === round ? null : touch({ ...game, round: next });
};
