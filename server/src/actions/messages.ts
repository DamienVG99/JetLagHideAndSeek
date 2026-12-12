// Berichten tussen spelers.

import type { ActionEnv } from "../game-state.ts";
import { type Game, type Player, type Message } from "../game-state.ts";
import { type Action } from "../game-schema.ts";
import { touch, newId } from "../game-helpers.ts";
import { GameError } from "../errors.ts";

const MAX_MESSAGES = 300;

export type MessageAction = Extract<Action, { type: "send-message" }>;

/** Berichten tussen spelers. */
export const messageAction = (
    game: Game,
    me: Player,
    action: MessageAction,
    ctx: ActionEnv,
): Game => {
    const { now } = ctx;
    switch (action.type) {
        case "send-message": {
            if (!game.options.chat) {
                throw new GameError("Berichten staan uit in dit spel");
            }
            if (action.to === "team" && !me.teamId) {
                throw new GameError("Je zit nog niet in een team");
            }
            const message: Message = {
                id: newId(),
                at: now,
                from: me.id,
                to: action.to,
                teamId: action.to === "team" ? me.teamId : null,
                text: action.text,
            };
            return touch({
                ...game,
                messages: [...game.messages, message].slice(-MAX_MESSAGES),
            });
        }
    }
};
