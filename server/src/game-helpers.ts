// Gedeelde controles en hulpfuncties voor de acties.
import { randomBytes } from "node:crypto";

import { type Game, type Player } from "./game-state.ts";
import { curseActive, isSeeking, moveActive, type Round } from "./round.ts";
import { GameError } from "./errors.ts";

export const newId = () => randomBytes(6).toString("base64url");

export const touch = (game: Game): Game => ({
    ...game,
    version: game.version + 1,
    updatedAt: Date.now(),
});

export const requireHost = (game: Game, playerId: string) => {
    if (game.hostId !== playerId) {
        throw new GameError("Alleen de spelleider kan dit", 403);
    }
};
export const requireTeam = (game: Game, teamId: string | null) => {
    if (teamId !== null && !game.teams.some((t) => t.id === teamId)) {
        throw new GameError("Team bestaat niet", 404);
    }
};
export const requirePlayer = (game: Game, playerId: string) => {
    const player = game.players.find((p) => p.id === playerId);
    if (!player) throw new GameError("Speler bestaat niet", 404);
    return player;
};
export const setTeam = (
    game: Game,
    playerId: string,
    teamId: string | null,
) => ({
    ...game,
    players: game.players.map((p) =>
        p.id === playerId ? { ...p, teamId } : p,
    ),
});

/** Mag deze speler nu een vraag stellen? (Gedeeld door gewone en foto-vragen.) */
export const requireCanAsk = (
    game: Game,
    round: Round,
    me: Player,
    now: number,
) => {
    if (isHider(game, me)) {
        throw new GameError("Alleen zoekers stellen vragen", 403);
    }
    if (round.foundClaim) {
        throw new GameError("Eerst moet 'gevonden' afgehandeld zijn");
    }
    if (!isSeeking(round, now)) {
        throw new GameError(
            "Vragen stellen kan pas als de verstoptijd voorbij is",
        );
    }
    if (round.pendingKey !== null) {
        throw new GameError(
            "Er staat nog een vraag open; wacht op het antwoord",
        );
    }
    if (moveActive(round, now)) {
        throw new GameError(
            "De verstoppers verhuizen (move): wacht tot de klok afgelopen is",
        );
    }
    if (round.moves.length && !round.hiderStop) {
        throw new GameError(
            "De verstoppers hebben na hun move nog geen nieuwe halte vastgezet",
        );
    }
    if (round.banUntil !== null && now < round.banUntil) {
        throw new GameError(
            "Er loopt een vragenstop: vragen stellen kan nu niet",
        );
    }
    if (round.curses.some((c) => c.blocksQuestions && curseActive(c, now))) {
        throw new GameError("Er loopt een curse: vragen stellen kan nu niet");
    }
};

export const isHider = (game: Game, player: Player) =>
    !!game.round && player.teamId === game.round.hiderTeamId;

export const requireRound = (game: Game) => {
    if (game.status !== "playing" || !game.round || !game.content) {
        throw new GameError("Het spel loopt niet");
    }
    if (game.round.endedAt !== null) {
        throw new GameError("Deze ronde is afgelopen");
    }
    return game.round;
};

export const requireHiderOf = (game: Game, player: Player) => {
    if (!isHider(game, player)) {
        throw new GameError("Alleen het verstopteam kan dit", 403);
    }
};

export const requireOpenQuestion = (round: Round, key: number) => {
    if (round.pendingKey !== key) {
        throw new GameError("Deze vraag staat niet open");
    }
    if (round.offer) {
        throw new GameError(
            "Kies eerst welke kaarten je houdt van de vorige vraag",
        );
    }
    return round.asked.find((q) => q.key === key)!;
};

export const requireCurse = (round: Round, curseId: string) => {
    const curse = round.curses.find((c) => c.id === curseId);
    if (!curse) throw new GameError("Curse niet gevonden", 404);
    return curse;
};

export const updateCurse = (
    round: Round,
    curseId: string,
    changes: Partial<Round["curses"][number]>,
): Round => ({
    ...round,
    curses: round.curses.map((c) =>
        c.id === curseId ? { ...c, ...changes } : c,
    ),
});
