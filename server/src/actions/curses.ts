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
import { curseActive, log, type Curse, type Round } from "../round.ts";
import { GameError } from "../errors.ts";
import type { Proof } from "../content.ts";

export type CurseAction = Extract<
    Action,
    {
        type:
            | "curse-pay"
            | "curse-resolve"
            | "curse-station"
            | "curse-done"
            | "confirm-curse"
            | "reject-curse"
            | "curse-penalty";
    }
>;

/** Bewijs voor de casting cost van een curse (foto of video, al opgeslagen). */
export type CurseProof = {
    file?: { id: string; type: string };
    /** Dobbelsteen: wat er gegooid is. */
    roll?: number;
};

/** Mag dit bewijs bij deze opdracht? (foto of video, zoals de kaart vraagt) */
export const proofAccepts = (proof: Proof, type: string) =>
    proof === "photo-or-video"
        ? /^(image|video)\//.test(type)
        : proof === "photo"
          ? type.startsWith("image/")
          : proof === "video"
            ? type.startsWith("video/")
            : false;

/**
 * Zoekers melden dat de opdracht van een curse klaar is, met bewijs als de
 * curse dat vraagt. De verstoppers bevestigen of keuren af.
 */
export const claimCurseDone = (
    game: Game,
    playerId: string,
    curseId: string,
    file?: { id: string; type: string },
    now = Date.now(),
): Game => {
    const me = game.players.find((p) => p.id === playerId);
    if (!me) throw new GameError("Speler bestaat niet", 404);
    const round = requireRound(game);
    if (isHider(game, me)) {
        throw new GameError("Alleen zoekers voltooien een curse", 403);
    }
    const curse = requireCurse(round, curseId);
    if (!curse.requiresCompletion || !curseActive(curse, now)) {
        throw new GameError("Deze curse hoeft niet voltooid te worden");
    }
    if (curse.completionClaim) {
        throw new GameError("Al gemeld; wacht op de verstoppers");
    }
    const proof = curse.completionProof ?? "none";
    if (proof !== "none") {
        if (!file) throw new GameError("Voor deze opdracht is bewijs nodig");
        if (!proofAccepts(proof, file.type)) {
            throw new GameError(
                proof === "video"
                    ? "Voor deze opdracht is een video nodig"
                    : "Voor deze opdracht is een foto nodig",
            );
        }
    } else if (file) {
        throw new GameError("Voor deze opdracht is geen bewijs nodig");
    }
    return touch({
        ...game,
        round: log(
            updateCurse(round, curse.id, {
                completionClaim: {
                    at: now,
                    by: me.id,
                    ...(file ? { file } : {}),
                },
            }),
            { at: now, by: me.id, kind: "curse-done-claim" },
        ),
    });
};

/**
 * De verstoppers betalen de casting cost van een curse (opdracht of
 * dobbelsteen) met hun bewijs. Pas daarna gaat de curse in.
 */
export const payCurse = (
    game: Game,
    playerId: string,
    curseId: string,
    { file, roll }: CurseProof,
    now = Date.now(),
): Game => {
    const me = game.players.find((p) => p.id === playerId);
    if (!me) throw new GameError("Speler bestaat niet", 404);
    const round = requireRound(game);
    requireHiderOf(game, me);
    const curse = requireCurse(round, curseId);
    const cost = curse.cost;
    if (!cost?.pending) {
        throw new GameError("Voor deze curse hoef je niets meer te doen");
    }
    if (cost.proof && cost.proof !== "none") {
        if (!file) throw new GameError("Voor deze opdracht is bewijs nodig");
        if (!proofAccepts(cost.proof, file.type)) {
            throw new GameError(
                cost.proof === "video"
                    ? "Voor deze opdracht is een video nodig"
                    : "Voor deze opdracht is een foto nodig",
            );
        }
    } else if (file) {
        throw new GameError("Voor deze opdracht is geen bewijs nodig");
    }
    let noEffect = false;
    if (cost.kind === "dice") {
        if (!Number.isInteger(roll) || roll! < 1 || roll! > cost.sides!) {
            throw new GameError(
                "Vul in wat je gegooid hebt (1 tot en met {n})",
                400,
                {
                    n: cost.sides,
                },
            );
        }
        noEffect = (roll! % 2 === 0) === (cost.noEffectOn === "even");
    }
    const changes: Partial<Curse> = {
        cost: {
            ...cost,
            pending: false,
            paidAt: now,
            ...(file ? { file } : {}),
            ...(roll !== undefined && cost.kind === "dice" ? { roll } : {}),
        },
        endsAt: cost.durationMinutes
            ? now + cost.durationMinutes * 60_000
            : null,
        // Geen effect: de curse is meteen voorbij.
        ...(noEffect ? { completedAt: now } : {}),
    };
    return touch({
        ...game,
        round: log(updateCurse(round, curse.id, changes), {
            at: now,
            by: me.id,
            kind: noEffect ? "curse-no-effect" : "curse-paid",
            // Pas nu zien de zoekers de curse (het spelen zelf stond niet in hun log).
            played: curse.card,
        }),
    });
};

/** Curses afronden of afkeuren. */
export const curseAction = (
    game: Game,
    me: Player,
    action: CurseAction,
    ctx: ActionEnv,
): Game => {
    const { now } = ctx;
    switch (action.type) {
        case "curse-pay":
            return payCurse(game, me.id, action.curseId, {}, now);

        case "curse-resolve": {
            // Voorwaardelijke curse: de verstoppers melden of het de zoekers gelukt is.
            const round = requireRound(game);
            requireHiderOf(game, me);
            const curse = requireCurse(round, action.curseId);
            if (!curse.resolution || curse.resolved) {
                throw new GameError("Deze curse heeft niets af te handelen");
            }
            if (round.offer) {
                throw new GameError(
                    "Kies eerst welke kaarten je houdt van de vorige vraag",
                );
            }
            const fail = action.success ? null : curse.resolution;
            const drawn = fail?.failDraw
                ? round.deck.slice(0, fail.failDraw)
                : [];
            let next: Round = {
                ...updateCurse(round, curse.id, {
                    resolved: true,
                    completedAt: now,
                }),
                banUntil: fail?.failBanMinutes
                    ? now + fail.failBanMinutes * 60_000
                    : round.banUntil,
                deck: round.deck.slice(drawn.length),
                offer: drawn.length
                    ? {
                          cards: drawn,
                          keep: Math.min(fail?.failKeep ?? 0, drawn.length),
                          questionKey: 0,
                      }
                    : null,
            };
            next = log(next, { at: now, by: me.id, kind: "curse-done" });
            if (drawn.length) {
                next = log(next, {
                    at: now,
                    by: me.id,
                    kind: "draw",
                    cards: drawn,
                });
            }
            return touch({ ...game, round: next });
        }

        case "curse-station": {
            // Trekken en houden per halte (zolang de zoekers onderweg zijn).
            const round = requireRound(game);
            requireHiderOf(game, me);
            const curse = requireCurse(round, action.curseId);
            if (!curse.perStation || !curseActive(curse, now)) {
                throw new GameError("Deze curse loopt niet");
            }
            if (round.offer) {
                throw new GameError(
                    "Kies eerst welke kaarten je houdt van de vorige vraag",
                );
            }
            const drawn = round.deck.slice(0, curse.perStation.draw);
            if (!drawn.length) throw new GameError("Het deck is leeg");
            let next: Round = {
                ...round,
                deck: round.deck.slice(drawn.length),
                offer: {
                    cards: drawn,
                    keep: Math.min(curse.perStation.keep, drawn.length),
                    questionKey: 0,
                },
            };
            next = log(next, {
                at: now,
                by: me.id,
                kind: "draw",
                cards: drawn,
            });
            return touch({ ...game, round: next });
        }

        case "curse-done":
            return claimCurseDone(game, me.id, action.curseId, undefined, now);

        case "curse-penalty": {
            // De verstoppers melden dat de zoekers de curse overtraden: bonus.
            const round = requireRound(game);
            requireHiderOf(game, me);
            const curse = requireCurse(round, action.curseId);
            if (!curse.penaltyMinutes) {
                throw new GameError("Op deze curse staat geen bonus");
            }
            if (curse.cost?.pending) {
                throw new GameError("Deze curse is nog niet ingegaan");
            }
            if (curse.penaltyAt != null) {
                throw new GameError("Deze overtreding is al gemeld");
            }
            return touch({
                ...game,
                round: log(
                    updateCurse(
                        {
                            ...round,
                            penaltyMinutes:
                                round.penaltyMinutes + curse.penaltyMinutes,
                        },
                        curse.id,
                        { penaltyAt: now },
                    ),
                    { at: now, by: me.id, kind: "curse-penalty" },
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
