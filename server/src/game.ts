// Spelstand en de acties die spelers mogen doen. De server is de scheidsrechter:
// elke actie wordt hier gecontroleerd voordat de stand verandert.
import { randomBytes, randomInt } from "node:crypto";

import { z } from "zod";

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
    /** Speelgebied zoals de kaart-app het opslaat (regio's of polygoon). */
    map: unknown;
    /** Vragen zoals de kaart-app ze opslaat. */
    questions: unknown[];
};

export class GameError extends Error {
    readonly status: number;
    constructor(message: string, status = 400) {
        super(message);
        this.status = status;
    }
}

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const newGameCode = () =>
    Array.from(
        { length: 6 },
        () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)],
    ).join("");
export const normalizeCode = (code: string) =>
    code.toUpperCase().replace(/[^A-Z0-9]/g, "");

const newId = () => randomBytes(6).toString("base64url");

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
    z.object({ type: z.literal("back-to-lobby") }),
    z.object({ type: z.literal("set-map"), map: json }),
    z.object({
        type: z.literal("set-questions"),
        questions: z.array(z.unknown()).max(500).and(json),
    }),
]);
export type Action = z.infer<typeof actionSchema>;

export const createGame = (hostName: string, now = Date.now()) => {
    const host: Player = {
        id: newId(),
        name: name.parse(hostName),
        teamId: null,
    };
    const game: Game = {
        code: newGameCode(),
        createdAt: now,
        updatedAt: now,
        version: 1,
        status: "lobby",
        hostId: host.id,
        players: [host],
        teams: [],
        hiderTeamId: null,
        map: null,
        questions: [],
    };
    return { game, player: host };
};

export const addPlayer = (game: Game, playerName: string) => {
    if (game.players.length >= 50) throw new GameError("Spel is vol");
    const player: Player = {
        id: newId(),
        name: name.parse(playerName),
        teamId: null,
    };
    return {
        game: touch({ ...game, players: [...game.players, player] }),
        player,
    };
};

const touch = (game: Game): Game => ({
    ...game,
    version: game.version + 1,
    updatedAt: Date.now(),
});

const requireHost = (game: Game, playerId: string) => {
    if (game.hostId !== playerId) {
        throw new GameError("Alleen de spelleider kan dit", 403);
    }
};
const requireTeam = (game: Game, teamId: string | null) => {
    if (teamId !== null && !game.teams.some((t) => t.id === teamId)) {
        throw new GameError("Team bestaat niet", 404);
    }
};
const requirePlayer = (game: Game, playerId: string) => {
    const player = game.players.find((p) => p.id === playerId);
    if (!player) throw new GameError("Speler bestaat niet", 404);
    return player;
};
const setTeam = (game: Game, playerId: string, teamId: string | null) => ({
    ...game,
    players: game.players.map((p) =>
        p.id === playerId ? { ...p, teamId } : p,
    ),
});

/**
 * Voert een actie van `playerId` uit en geeft de nieuwe stand terug.
 * Gooit een GameError als het niet mag.
 */
export const applyAction = (
    game: Game,
    playerId: string,
    rawAction: unknown,
): Game => {
    const parsed = actionSchema.safeParse(rawAction);
    if (!parsed.success) {
        throw new GameError(
            `Ongeldige actie: ${parsed.error.issues[0]?.message ?? "onbekend"}`,
        );
    }
    const action = parsed.data;
    const me = requirePlayer(game, playerId);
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
            return touch({ ...game, status: "playing" });
        }

        case "back-to-lobby":
            requireHost(game, me.id);
            return touch({ ...game, status: "lobby" });

        case "set-map":
            requireHost(game, me.id);
            return touch({ ...game, map: action.map });

        case "set-questions":
            if (inLobby) {
                throw new GameError(
                    "Vragen stellen kan pas als het spel loopt",
                );
            }
            return touch({ ...game, questions: action.questions as unknown[] });
    }
};

/** Wat een speler van het spel te zien krijgt. Later: hand alleen voor verstoppers. */
export const viewFor = (game: Game, _playerId: string) => game;
