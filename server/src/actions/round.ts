// Ronde: starten, verstoptijd, gevonden en volgende ronde.

import type { ActionEnv } from "../game-state.ts";
import { type Game, type Player } from "../game-state.ts";
import { type Action } from "../game-schema.ts";
import {
    touch,
    requireHost,
    isHider,
    requireRound,
    requireHiderOf,
} from "../game-helpers.ts";
import { applyExpert, deckCards, rulesForSize, sizesOf } from "../content.ts";
import {
    bonusMinutes,
    rollRandomBonuses,
    percentBonusMinutes,
    trapBonusMinutes,
    pausedMs,
    isSeeking,
    log,
    newRound,
    type RoundResult,
} from "../round.ts";
import { GameError } from "../errors.ts";
import { distanceMeters, zoneMeters } from "../endgame.ts";

/** Marge voor GPS-onnauwkeurigheid bij het vastzetten (m). */
export const LOCK_GPS_SLACK_M = 25;

export type RoundAction = Extract<
    Action,
    {
        type:
            | "start"
            | "end-hiding"
            | "claim-found"
            | "confirm-found"
            | "set-hider-start"
            | "set-hider-stop"
            | "reject-found"
            | "next-round";
    }
>;

/** Ronde: starten, verstoptijd, gevonden en volgende ronde. */
export const roundAction = (
    game: Game,
    me: Player,
    action: RoundAction,
    ctx: ActionEnv,
): Game => {
    const inLobby = game.status === "lobby";
    const { now } = ctx;
    switch (action.type) {
        case "start": {
            requireHost(game, me.id);
            if (!inLobby) throw new GameError("Het spel loopt al");
            const used = new Set(game.players.map((p) => p.teamId));
            if (game.players.some((p) => p.teamId === null)) {
                throw new GameError("Nog niet iedereen zit in een team");
            }
            if (game.teams.filter((t) => used.has(t.id)).length < 2) {
                throw new GameError(
                    "Er zijn minstens twee teams met spelers nodig",
                );
            }
            if (!game.hiderTeamId || !used.has(game.hiderTeamId)) {
                throw new GameError("Kies welk team zich verstopt");
            }
            if (!game.map) throw new GameError("Kies eerst het speelgebied");
            const content = ctx.content;
            if (!content?.ok) {
                throw new GameError(
                    "De kaarten of regels op de server ontbreken of bevatten fouten",
                );
            }
            const sizes = sizesOf(content.rules);
            if (sizes.length && (!game.size || !sizes.includes(game.size))) {
                throw new GameError("Kies eerst de spelgrootte");
            }
            // Het basisspel en de uitbreidingen die aan staan (Expert mode
            // haalt ook basiskaarten weg).
            const { cards, expert } = deckCards(
                content.cards,
                content.expansions,
                game.disabledExpansions,
                game.size,
            );
            if (!cards.length) {
                throw new GameError("Er zitten geen kaarten in het deck");
            }
            const rules = rulesForSize(
                expert ? applyExpert(content.rules) : content.rules,
                sizes.length ? game.size : null,
            );
            const hidingZone = game.options.hidingZone ?? rules.hidingZone;
            const snapshot = {
                // De straal uit de lobby gaat voor op die van de spelgrootte.
                rules: hidingZone ? { ...rules, hidingZone } : rules,
                cards,
                ...(expert ? { expert } : {}),
            };
            return touch({
                ...game,
                status: "playing",
                content: snapshot,
                questions: [],
                results: [],
                round: newRound(1, game.hiderTeamId, snapshot, now),
            });
        }

        case "end-hiding": {
            // Klaar met verstoppen: het zoeken begint meteen.
            const round = requireRound(game);
            if (!isHider(game, me) && game.hostId !== me.id) {
                throw new GameError(
                    "Alleen het verstopteam of de spelleider kan dit",
                    403,
                );
            }
            if (now >= round.hidingEndsAt) {
                throw new GameError("De verstoptijd is al voorbij");
            }
            return touch({
                ...game,
                round: log(
                    { ...round, hidingEndsAt: now },
                    { at: now, by: me.id, kind: "hiding-ended" },
                ),
            });
        }

        case "claim-found": {
            const round = requireRound(game);
            if (isHider(game, me)) {
                throw new GameError("Alleen zoekers melden 'gevonden'", 403);
            }
            if (!isSeeking(round, now)) {
                throw new GameError("De verstoptijd is nog niet voorbij");
            }
            if (round.foundClaim) {
                throw new GameError("'Gevonden' is al gemeld");
            }
            return touch({
                ...game,
                round: log(
                    { ...round, foundClaim: { at: now, by: me.id } },
                    { at: now, by: me.id, kind: "found-claim" },
                ),
            });
        }

        case "confirm-found": {
            const round = requireRound(game);
            requireHiderOf(game, me);
            const claim = round.foundClaim;
            if (!claim) throw new GameError("Niemand heeft 'gevonden' gemeld");
            // Tijd dat de verstoptijd stilstond door een te laat antwoord telt niet mee.
            const paused = pausedMs(round, game.content!.rules, claim.at);
            const seekingMs = Math.max(
                0,
                claim.at - round.hidingEndsAt - paused,
            );
            const rolls = rollRandomBonuses(
                game.content!,
                round.hand,
                game.size,
            );
            const bonus =
                bonusMinutes(game.content!, round.hand, game.size) +
                rolls.reduce((sum, r) => sum + r.minutes, 0) +
                percentBonusMinutes(
                    game.content!,
                    round.hand,
                    game.size,
                    seekingMs,
                ) +
                round.penaltyMinutes +
                trapBonusMinutes(round);
            const ended = log(
                { ...round, endedAt: claim.at, pendingKey: null },
                { at: now, by: me.id, kind: "round-end" },
            );
            const result: RoundResult = {
                number: round.number,
                hiderTeamId: round.hiderTeamId,
                startedAt: round.startedAt,
                hidingEndsAt: round.hidingEndsAt,
                endedAt: claim.at,
                seekingMs,
                pausedMs: paused,
                bonusMinutes: bonus,
                ...(rolls.length ? { bonusRolls: rolls } : {}),
                finalHand: round.hand,
                scoreMs: seekingMs + bonus * 60_000,
                asked: round.asked,
                // Gestelde vragen bewaren: bij de volgende ronde gaan ze weg.
                questions: [
                    ...round.moves.flatMap((m) => m.questions ?? []),
                    ...(game.questions as any[]).filter((q) =>
                        round.asked.some((a) => a.key === q?.key),
                    ),
                ],
                // De vaste plek gaat voor op wat de telefoon meestuurt.
                hiderLocation: round.hiderStop
                    ? { lat: round.hiderStop.lat, lng: round.hiderStop.lng }
                    : (action.location ?? null),
                log: ended.log,
            };
            return touch({
                ...game,
                results: [...game.results, result],
                round: ended,
            });
        }

        case "set-hider-start": {
            const round = requireRound(game);
            requireHiderOf(game, me);
            // Alleen tijdens de verstoptijd, en de eerste melding telt.
            if (
                !game.options.hidingReach ||
                now >= round.hidingEndsAt ||
                round.hiderStart
            ) {
                return game;
            }
            return touch({
                ...game,
                round: {
                    ...round,
                    hiderStart: { lat: action.lat, lng: action.lng },
                },
            });
        }

        case "set-hider-stop": {
            const round = requireRound(game);
            requireHiderOf(game, me);
            if (now < round.hidingEndsAt) {
                throw new GameError("De verstoptijd is nog niet voorbij");
            }
            // Eerste telefoon wint; na een move-kaart is de plek weer vrij.
            if (round.hiderStop) {
                throw new GameError("De verstopplek staat al vast");
            }
            // Vastzetten kan alleen binnen het verstopgebied (de straal) van de halte.
            const radius = zoneMeters(game);
            if (radius !== null) {
                const away = distanceMeters(action.from, action);
                if (away > radius + LOCK_GPS_SLACK_M) {
                    throw new GameError(
                        "Je zit {away} m van {stop}, buiten het verstopgebied van {radius} m. Ga eerst binnen de straal van een halte staan.",
                        409,
                        {
                            away: Math.round(away),
                            stop: action.name,
                            radius: Math.round(radius),
                        },
                    );
                }
            }
            return touch({
                ...game,
                round: {
                    ...round,
                    hiderStop: {
                        lat: action.lat,
                        lng: action.lng,
                        name: action.name,
                    },
                },
            });
        }

        case "reject-found": {
            const round = requireRound(game);
            requireHiderOf(game, me);
            if (!round.foundClaim) {
                throw new GameError("Niemand heeft 'gevonden' gemeld");
            }
            return touch({
                ...game,
                round: log(
                    { ...round, foundClaim: null },
                    { at: now, by: me.id, kind: "found-reject" },
                ),
            });
        }

        case "next-round": {
            requireHost(game, me.id);
            const round = game.round;
            if (game.status !== "playing" || !round) {
                throw new GameError("Het spel loopt niet");
            }
            if (round.endedAt === null) {
                throw new GameError("De huidige ronde is nog niet afgelopen");
            }
            const used = new Set(game.players.map((p) => p.teamId));
            const candidates = game.teams.filter((t) => used.has(t.id));
            let hiderTeamId = action.hiderTeamId;
            if (hiderTeamId) {
                if (!candidates.some((t) => t.id === hiderTeamId)) {
                    throw new GameError("Dat team kan zich niet verstoppen");
                }
            } else {
                // Standaard: het volgende team in de lijst.
                const i = candidates.findIndex(
                    (t) => t.id === round.hiderTeamId,
                );
                hiderTeamId = candidates[(i + 1) % candidates.length].id;
            }
            return touch({
                ...game,
                hiderTeamId,
                questions: [],
                round: newRound(
                    round.number + 1,
                    hiderTeamId,
                    game.content!,
                    now,
                ),
            });
        }
    }
};
