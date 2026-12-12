// Curses afronden of afkeuren.

import type { ActionEnv } from "../game-state.ts";
import { type Game, type Player } from "../game-state.ts";
import { type Action } from "../game-schema.ts";
import {
    touch,
    isHider,
    requireRound,
    requireHiderOf,
    requireCurse,
    updateCurse,
} from "../game-helpers.ts";
import { curseActive, log } from "../round.ts";
import { GameError } from "../errors.ts";

export type CurseAction = Extract<
    Action,
    { type: "curse-done" | "confirm-curse" | "reject-curse" }
>;

/** Curses afronden of afkeuren. */
export const curseAction = (
    game: Game,
    me: Player,
    action: CurseAction,
    ctx: ActionEnv,
): Game => {
    const { now } = ctx;
    switch (action.type) {
        case "curse-done": {
            const round = requireRound(game);
            if (isHider(game, me)) {
                throw new GameError("Alleen zoekers voltooien een curse", 403);
            }
            const curse = requireCurse(round, action.curseId);
            if (!curse.requiresCompletion || !curseActive(curse, now)) {
                throw new GameError("Deze curse hoeft niet voltooid te worden");
            }
            if (curse.completionClaim) {
                throw new GameError("Al gemeld; wacht op de verstoppers");
            }
            return touch({
                ...game,
                round: log(
                    updateCurse(round, curse.id, {
                        completionClaim: { at: now, by: me.id },
                    }),
                    { at: now, by: me.id, kind: "curse-done-claim" },
                ),
            });
        }

        case "confirm-curse":
        case "reject-curse": {
            const round = requireRound(game);
            requireHiderOf(game, me);
            const curse = requireCurse(round, action.curseId);
            if (!curse.completionClaim) {
                throw new GameError("De zoekers hebben niets gemeld");
            }
            const confirm = action.type === "confirm-curse";
            return touch({
                ...game,
                round: log(
                    updateCurse(
                        round,
                        curse.id,
                        confirm
                            ? { completedAt: now }
                            : { completionClaim: null },
                    ),
                    {
                        at: now,
                        by: me.id,
                        kind: confirm ? "curse-done" : "curse-done-reject",
                    },
                ),
            });
        }
    }
};
