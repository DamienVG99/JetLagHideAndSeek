// Spelstand en de acties die spelers mogen doen. De server is de scheidsrechter:
// elke actie wordt gecontroleerd voordat de stand verandert. Dit bestand is de
// ingang (createGame, addPlayer, applyAction); de acties zelf staan per
// onderwerp in `actions/`, de types in `game-state.ts` en de schema's in
// `game-schema.ts`.
import { GameError } from "./errors.ts";
import { cardAction } from "./actions/cards.ts";
import { curseAction } from "./actions/curses.ts";
import { lobbyAction } from "./actions/lobby.ts";
import { messageAction } from "./actions/messages.ts";
import { questionAction } from "./actions/questions.ts";
import { roundAction } from "./actions/round.ts";
import { actionSchema, playerName } from "./game-schema.ts";
import { newId, requirePlayer, touch } from "./game-helpers.ts";
import {
    DEFAULT_OPTIONS,
    newGameCode,
    type ActionContext,
    type Game,
    type Player,
} from "./game-state.ts";
import { both } from "./i18n.ts";
import { describeIssue } from "./issues.ts";

export { GameError };
export * from "./game-state.ts";
export { actionSchema, type Action } from "./game-schema.ts";
export { answerPhoto } from "./actions/questions.ts";
export { payCurse, claimCurseDone, type CurseProof } from "./actions/curses.ts";
export { viewFor } from "./game-view.ts";

export const createGame = (hostName: string, now = Date.now()) => {
    const host: Player = {
        id: newId(),
        name: playerName.parse(hostName),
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
        groupCode: null,
        size: null,
        disabledExpansions: [],
        map: null,
        questions: [],
        content: null,
        round: null,
        results: [],
        options: { ...DEFAULT_OPTIONS },
        messages: [],
    };
    return { game, player: host };
};

export const addPlayer = (game: Game, newName: string) => {
    if (game.players.length >= 50) throw new GameError("Spel is vol");
    const player: Player = {
        id: newId(),
        name: playerName.parse(newName),
        teamId: null,
    };
    return {
        game: touch({ ...game, players: [...game.players, player] }),
        player,
    };
};

/**
 * Voert een actie van `playerId` uit en geeft de nieuwe stand terug.
 * Gooit een GameError als het niet mag.
 */
export const applyAction = (
    game: Game,
    playerId: string,
    rawAction: unknown,
    ctx: ActionContext = {},
): Game => {
    const parsed = actionSchema.safeParse(rawAction);
    if (!parsed.success) {
        const issue = parsed.error.issues[0];
        throw new GameError("Ongeldige actie: {reason}", 400, {
            reason: issue ? describeIssue(issue) : both("Ongeldige invoer"),
        });
    }
    const action = parsed.data;
    const now = ctx.now ?? Date.now();
    const me = requirePlayer(game, playerId);
    const env = { content: ctx.content, now };

    switch (action.type) {
        case "rename-self":
        case "create-team":
        case "rename-team":
        case "delete-team":
        case "join-team":
        case "move-player":
        case "remove-player":
        case "make-host":
        case "set-hider-team":
        case "back-to-lobby":
        case "set-expansion":
        case "set-option":
        case "set-vehicles":
        case "set-stop-filters":
        case "set-hiding-zone":
        case "set-size":
        case "set-map":
            return lobbyAction(game, me, action);

        case "start":
        case "end-hiding":
        case "claim-found":
        case "confirm-found":
        case "set-hider-start":
        case "set-hider-stop":
        case "reject-found":
        case "next-round":
            return roundAction(game, me, action, env);

        case "send-message":
            return messageAction(game, me, action, env);

        case "set-questions":
        case "ask-question":
        case "ask-photo":
        case "ask-weather":
        case "answer-weather":
        case "cannot-answer":
        case "answer-question":
            return questionAction(game, me, action, env);

        case "keep-cards":
        case "gamble-roll":
        case "discard-card":
        case "play-card":
        case "time-trap-trigger":
        case "time-trap-dispute":
        case "time-trap-revert":
        case "time-trap-reject":
            return cardAction(game, me, action, env);

        case "curse-pay":
        case "curse-resolve":
        case "curse-station":
        case "curse-done":
        case "confirm-curse":
        case "reject-curse":
        case "curse-penalty":
            return curseAction(game, me, action, env);
    }
};
