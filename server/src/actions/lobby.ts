// Lobby: teams, spelers en spelinstellingen.

import { type Game, type Player } from "../game-state.ts";
import { type Action } from "../game-schema.ts";
import {
    touch,
    newId,
    requireHost,
    requireTeam,
    requirePlayer,
    setTeam,
} from "../game-helpers.ts";
import { GameError } from "../errors.ts";

const MAX_HIDING_ZONE_METERS = 50_000;
export const UNIT_METERS = {
    meters: 1,
    kilometers: 1000,
    miles: 1609.344,
} as const;

export type LobbyAction = Extract<
    Action,
    {
        type:
            | "rename-self"
            | "create-team"
            | "rename-team"
            | "delete-team"
            | "join-team"
            | "move-player"
            | "remove-player"
            | "make-host"
            | "set-hider-team"
            | "back-to-lobby"
            | "set-expansion"
            | "set-option"
            | "set-vehicles"
            | "set-stop-filters"
            | "set-hiding-zone"
            | "set-size"
            | "set-map";
    }
>;

/** Lobby: teams, spelers en spelinstellingen. */
export const lobbyAction = (
    game: Game,
    me: Player,
    action: LobbyAction,
): Game => {
    const inLobby = game.status === "lobby";
    switch (action.type) {
        case "rename-self":
            return touch({
                ...game,
                players: game.players.map((p) =>
                    p.id === me.id ? { ...p, name: action.name } : p,
                ),
            });

        case "create-team": {
            if (game.teams.length >= 10) throw new GameError("Te veel teams");
            const team = { id: newId(), name: action.name };
            // Wie een team maakt en nog geen team heeft, gaat er meteen in.
            const withTeam = { ...game, teams: [...game.teams, team] };
            return touch(
                me.teamId === null && inLobby
                    ? setTeam(withTeam, me.id, team.id)
                    : withTeam,
            );
        }

        case "rename-team":
            requireTeam(game, action.teamId);
            if (me.teamId !== action.teamId) requireHost(game, me.id);
            return touch({
                ...game,
                teams: game.teams.map((t) =>
                    t.id === action.teamId ? { ...t, name: action.name } : t,
                ),
            });

        case "delete-team":
            requireHost(game, me.id);
            requireTeam(game, action.teamId);
            if (!inLobby) throw new GameError("Kan alleen in de lobby");
            return touch({
                ...game,
                teams: game.teams.filter((t) => t.id !== action.teamId),
                players: game.players.map((p) =>
                    p.teamId === action.teamId ? { ...p, teamId: null } : p,
                ),
                hiderTeamId:
                    game.hiderTeamId === action.teamId
                        ? null
                        : game.hiderTeamId,
            });

        case "join-team":
            requireTeam(game, action.teamId);
            if (!inLobby) {
                throw new GameError("Van team wisselen kan alleen in de lobby");
            }
            return touch(setTeam(game, me.id, action.teamId));

        case "move-player":
            requireHost(game, me.id);
            requirePlayer(game, action.playerId);
            requireTeam(game, action.teamId);
            if (!inLobby) throw new GameError("Kan alleen in de lobby");
            return touch(setTeam(game, action.playerId, action.teamId));

        case "remove-player":
            requireHost(game, me.id);
            requirePlayer(game, action.playerId);
            if (action.playerId === me.id) {
                throw new GameError("Je kunt jezelf niet verwijderen");
            }
            return touch({
                ...game,
                players: game.players.filter((p) => p.id !== action.playerId),
            });

        case "make-host":
            requireHost(game, me.id);
            requirePlayer(game, action.playerId);
            return touch({ ...game, hostId: action.playerId });

        case "set-hider-team":
            requireHost(game, me.id);
            requireTeam(game, action.teamId);
            if (!inLobby) throw new GameError("Kan alleen in de lobby");
            return touch({ ...game, hiderTeamId: action.teamId });

        case "back-to-lobby":
            requireHost(game, me.id);
            return touch({
                ...game,
                status: "lobby",
                round: null,
                questions: [],
            });

        case "set-expansion": {
            requireHost(game, me.id);
            if (!inLobby) throw new GameError("Kan alleen in de lobby");
            const others = game.disabledExpansions.filter(
                (id) => id !== action.expansion,
            );
            return touch({
                ...game,
                disabledExpansions: action.enabled
                    ? others
                    : [...others, action.expansion],
            });
        }

        case "set-option":
            requireHost(game, me.id);
            if (
                (action.option === "thermometerKeepStart" ||
                    action.option === "hidingReach") &&
                !inLobby
            ) {
                throw new GameError("Kan alleen in de lobby");
            }
            return touch({
                ...game,
                options: { ...game.options, [action.option]: action.value },
            });

        case "set-vehicles":
            requireHost(game, me.id);
            if (!inLobby) throw new GameError("Kan alleen in de lobby");
            return touch({
                ...game,
                options: { ...game.options, vehicles: action.mode },
            });

        case "set-stop-filters":
            requireHost(game, me.id);
            if (!inLobby) throw new GameError("Kan alleen in de lobby");
            return touch({
                ...game,
                options: {
                    ...game.options,
                    stopFilters: [...new Set(action.filters)],
                },
            });

        case "set-hiding-zone": {
            requireHost(game, me.id);
            if (!inLobby) throw new GameError("Kan alleen in de lobby");
            const zone = action.zone;
            if (
                zone &&
                zone.radius * UNIT_METERS[zone.unit] > MAX_HIDING_ZONE_METERS
            ) {
                throw new GameError("Die straal is te groot");
            }
            return touch({
                ...game,
                options: { ...game.options, hidingZone: zone },
            });
        }

        case "set-size":
            requireHost(game, me.id);
            if (!inLobby) throw new GameError("Kan alleen in de lobby");
            return touch({ ...game, size: action.size });

        case "set-map":
            requireHost(game, me.id);
            if (!inLobby) {
                throw new GameError(
                    "Het speelgebied kan alleen in de lobby veranderen",
                );
            }
            return touch({ ...game, map: action.map });
    }
};
