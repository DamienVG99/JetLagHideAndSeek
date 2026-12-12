// Kaarten: houden, weggooien en spelen.

import type { ActionEnv } from "../game-state.ts";
import { type Game, type Player } from "../game-state.ts";
import { type Action } from "../game-schema.ts";
import { resolveCastingCost } from "../content.ts";
import { touch, newId, requireRound, requireHiderOf } from "../game-helpers.ts";
import {
    cardIdOf,
    handLimit,
    log,
    questionSubject,
    type Round,
} from "../round.ts";
import { GameError } from "../errors.ts";
import type { CurseCost } from "../round.ts";

type PlayAction = Extract<Action, { type: "play-card" }>;

/**
 * Een kaart uit de hand spelen. Kosten (weggooien) worden eerst betaald;
 * daarna doet de server het effect van de kaart.
 */
const playCard = (
    game: Game,
    me: Player,
    action: PlayAction,
    now: number,
): Partial<Game> => {
    let round = requireRound(game);
    requireHiderOf(game, me);
    const content = game.content!;
    if (!round.hand.includes(action.card)) {
        throw new GameError("Die kaart zit niet in je hand");
    }
    const card = content.cards.find((c) => c.id === cardIdOf(action.card));
    if (!card) throw new GameError("Onbekende kaart");
    const effect = card.effect;
    if (effect.kind === "time-bonus") {
        throw new GameError(
            "Een tijdbonus speel je niet: hij telt als hij aan het eind in je hand zit",
        );
    }

    const discard = [...new Set(action.discard)];
    if (discard.includes(action.card)) {
        throw new GameError("Je kunt de gespeelde kaart niet ook weggooien");
    }
    if (discard.some((c) => !round.hand.includes(c))) {
        throw new GameError("Je kunt alleen kaarten uit je hand weggooien");
    }
    const cost = card.cost?.discard ?? 0;
    const needed = cost + (effect.kind === "discard-draw" ? effect.discard : 0);
    if (discard.length !== needed) {
        throw new GameError(
            needed === 1
                ? "Kies precies 1 kaart om weg te gooien"
                : "Kies precies {n} kaarten om weg te gooien",
            400,
            { n: needed },
        );
    }
    if (effect.kind === "duplicate") {
        if (!action.target || !round.hand.includes(action.target)) {
            throw new GameError("Kies welke kaart je wilt dupliceren");
        }
        if (action.target === action.card || discard.includes(action.target)) {
            throw new GameError("Die kaart kun je niet dupliceren");
        }
    }

    // Casting cost van een curse
    const castingCost =
        effect.kind === "curse" && card.castingCost
            ? resolveCastingCost(card.castingCost, game.size)
            : null;
    const castingDiscard = [...new Set(action.castingDiscard)];
    let curseCost: CurseCost | null = null;
    let handDiscard: string[] = [];
    if (castingCost?.kind === "discard-cards") {
        if (castingDiscard.length !== castingCost.count) {
            throw new GameError(
                castingCost.count === 1
                    ? "Kies precies 1 kaart als casting cost"
                    : "Kies precies {n} kaarten als casting cost",
                400,
                { n: castingCost.count },
            );
        }
        if (
            castingDiscard.some(
                (c) =>
                    !round.hand.includes(c) ||
                    c === action.card ||
                    discard.includes(c),
            )
        ) {
            throw new GameError("Je kunt alleen kaarten uit je hand weggooien");
        }
        if (
            castingCost.cardType &&
            castingDiscard.some(
                (c) =>
                    content.cards.find((k) => k.id === cardIdOf(c))?.type !==
                    castingCost.cardType,
            )
        ) {
            throw new GameError(
                "Deze casting cost vraagt kaarten van een andere soort",
            );
        }
        curseCost = {
            kind: "discard",
            pending: false,
            discarded: castingDiscard.length,
        };
    } else if (castingDiscard.length) {
        throw new GameError("Deze curse heeft geen kaarten als casting cost");
    } else if (castingCost?.kind === "discard-hand") {
        handDiscard = round.hand.filter(
            (c) => c !== action.card && !discard.includes(c),
        );
        curseCost = {
            kind: "discard",
            pending: false,
            discarded: handDiscard.length,
        };
    } else if (castingCost?.kind === "seekers-condition") {
        if (!action.confirmed) {
            throw new GameError(
                "Bevestig dat de voorwaarde voor de zoekers klopt",
            );
        }
        curseCost = {
            kind: "seekers-condition",
            pending: false,
            ...(castingCost.minDistanceKm !== undefined
                ? { minDistanceKm: castingCost.minDistanceKm }
                : {}),
        };
    } else if (castingCost?.kind === "task") {
        curseCost = { kind: "task", pending: true, proof: castingCost.proof };
    } else if (castingCost?.kind === "dice") {
        curseCost = {
            kind: "dice",
            pending: true,
            proof: "video",
            sides: castingCost.sides,
            noEffectOn: castingCost.noEffect,
        };
    }
    const allDiscard = [...discard, ...castingDiscard, ...handDiscard];

    const pending = round.asked.find((q) => q.key === round.pendingKey);
    if ((effect.kind === "veto" || effect.kind === "randomize") && !pending) {
        throw new GameError("Er staat geen vraag open");
    }

    // Kaart en kosten uit de hand
    round = {
        ...round,
        hand: round.hand.filter(
            (c) => c !== action.card && !allDiscard.includes(c),
        ),
        discard: [...round.discard, action.card, ...allDiscard],
    };
    round = log(round, {
        at: now,
        by: me.id,
        kind: "play",
        played: action.card,
        ...(allDiscard.length ? { cards: allDiscard } : {}),
    });
    let questions = game.questions as any[];

    switch (effect.kind) {
        case "veto":
            round = log(
                {
                    ...round,
                    pendingKey: null,
                    asked: round.asked.map((q) =>
                        q.key === pending!.key
                            ? { ...q, answeredAt: now, vetoed: true }
                            : q,
                    ),
                },
                {
                    at: now,
                    by: me.id,
                    kind: "veto",
                    questionKey: pending!.key,
                },
            );
            break;

        case "randomize": {
            const replacement: any = action.question;
            const original = questions.find((q) => q?.key === pending!.key);
            if (
                !replacement ||
                replacement.key !== pending!.key ||
                replacement.id !== original?.id ||
                typeof replacement.data !== "object"
            ) {
                throw new GameError(
                    "Geen geldige vervangende vraag meegestuurd",
                );
            }
            questions = questions.map((q) =>
                q?.key === pending!.key
                    ? {
                          ...replacement,
                          data: { ...replacement.data, drag: false },
                      }
                    : q,
            );
            round = log(
                {
                    ...round,
                    asked: round.asked.map((q) =>
                        q.key === pending!.key
                            ? {
                                  ...q,
                                  randomized: true,
                                  subject: questionSubject(replacement),
                              }
                            : q,
                    ),
                },
                {
                    at: now,
                    by: me.id,
                    kind: "randomize",
                    questionKey: pending!.key,
                },
            );
            break;
        }

        case "duplicate":
            // De kaart wordt een kopie van de gekozen kaart.
            round = {
                ...round,
                // Gespeelde kaart gaat niet naar de aflegstapel: hij blijft als kopie.
                discard: round.discard.filter((c) => c !== action.card),
                hand: [
                    ...round.hand,
                    `${cardIdOf(action.target!)}#copy-${action.card.replace("#", "-")}`,
                ],
            };
            break;

        case "discard-draw": {
            const drawn = round.deck.slice(0, effect.draw);
            const limit = handLimit(content, round);
            if (round.hand.length + drawn.length > limit) {
                throw new GameError(
                    "Daarna zou je hand te vol zijn (max {max}). Gooi eerst kaarten weg.",
                    400,
                    { max: limit },
                );
            }
            round = log(
                {
                    ...round,
                    deck: round.deck.slice(drawn.length),
                    hand: [...round.hand, ...drawn],
                },
                { at: now, by: me.id, kind: "draw", cards: drawn },
            );
            break;
        }

        case "expand-hand":
            round = {
                ...round,
                handLimitBonus: round.handLimitBonus + effect.extra,
            };
            break;

        case "move":
            // De zoekers zien in het logboek en de spelbalk dat er verplaatst wordt.
            // De vaste plek vervalt: het team zet zich opnieuw vast.
            round = { ...round, hiderStop: null };
            break;

        case "curse":
            round = {
                ...round,
                curses: [
                    ...round.curses,
                    {
                        id: newId(),
                        card: action.card,
                        playedBy: me.id,
                        playedAt: now,
                        // Met een opdracht als casting cost gaat de tijd pas in na het bewijs.
                        endsAt:
                            effect.durationMinutes && !curseCost?.pending
                                ? now + effect.durationMinutes * 60_000
                                : null,
                        blocksQuestions: effect.blocksQuestions,
                        requiresCompletion: effect.requiresCompletion,
                        completionClaim: null,
                        completedAt: null,
                        cost: curseCost
                            ? {
                                  ...curseCost,
                                  ...(effect.durationMinutes
                                      ? {
                                            durationMinutes:
                                                effect.durationMinutes,
                                        }
                                      : {}),
                              }
                            : null,
                    },
                ],
            };
            break;
    }
    return { round, questions };
};

export type CardAction = Extract<
    Action,
    { type: "keep-cards" | "discard-card" | "play-card" }
>;

/** Kaarten: houden, weggooien en spelen. */
export const cardAction = (
    game: Game,
    me: Player,
    action: CardAction,
    ctx: ActionEnv,
): Game => {
    const { now } = ctx;
    switch (action.type) {
        case "keep-cards": {
            const round = requireRound(game);
            requireHiderOf(game, me);
            const offer = round.offer;
            if (!offer)
                throw new GameError("Er zijn geen kaarten om te kiezen");
            const keep = [...new Set(action.cards)];
            if (keep.length !== offer.keep) {
                throw new GameError(
                    offer.keep === 1
                        ? "Kies precies 1 kaart"
                        : "Kies precies {n} kaarten",
                    400,
                    { n: offer.keep },
                );
            }
            if (keep.some((c) => !offer.cards.includes(c))) {
                throw new GameError(
                    "Die kaart zat niet bij de getrokken kaarten",
                );
            }
            const limit = handLimit(game.content!, round);
            const over = round.hand.length + keep.length - limit;
            if (over > 0) {
                throw new GameError(
                    over === 1
                        ? "Je hand is vol (max {max}). Gooi eerst 1 kaart weg."
                        : "Je hand is vol (max {max}). Gooi eerst {n} kaarten weg.",
                    400,
                    { max: limit, n: over },
                );
            }
            const rest = offer.cards.filter((c) => !keep.includes(c));
            let next: Round = {
                ...round,
                hand: [...round.hand, ...keep],
                discard: [...round.discard, ...rest],
                offer: null,
            };
            next = log(next, { at: now, by: me.id, kind: "keep", cards: keep });
            if (rest.length) {
                next = log(next, {
                    at: now,
                    by: me.id,
                    kind: "discard",
                    cards: rest,
                });
            }
            return touch({ ...game, round: next });
        }

        case "discard-card": {
            const round = requireRound(game);
            requireHiderOf(game, me);
            if (!round.hand.includes(action.card)) {
                throw new GameError("Die kaart zit niet in je hand");
            }
            return touch({
                ...game,
                round: log(
                    {
                        ...round,
                        hand: round.hand.filter((c) => c !== action.card),
                        discard: [...round.discard, action.card],
                    },
                    {
                        at: now,
                        by: me.id,
                        kind: "discard",
                        cards: [action.card],
                    },
                ),
            });
        }

        case "play-card":
            return touch({
                ...game,
                ...playCard(game, me, action, now),
            });
    }
};
