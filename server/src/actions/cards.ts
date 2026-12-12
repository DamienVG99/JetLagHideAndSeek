// Kaarten: houden, weggooien en spelen.

import type { ActionEnv } from "../game-state.ts";
import { type Game, type Player } from "../game-state.ts";
import { type Action } from "../game-schema.ts";
import { touch, newId, requireRound, requireHiderOf } from "../game-helpers.ts";
import {
    cardIdOf,
    handLimit,
    log,
    questionSubject,
    type Round,
} from "../round.ts";
import { GameError } from "../errors.ts";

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
    const pending = round.asked.find((q) => q.key === round.pendingKey);
    if ((effect.kind === "veto" || effect.kind === "randomize") && !pending) {
        throw new GameError("Er staat geen vraag open");
    }

    // Kaart en kosten uit de hand
    round = {
        ...round,
        hand: round.hand.filter(
            (c) => c !== action.card && !discard.includes(c),
        ),
        discard: [...round.discard, action.card, ...discard],
    };
    round = log(round, {
        at: now,
        by: me.id,
        kind: "play",
        played: action.card,
        ...(discard.length ? { cards: discard } : {}),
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
                        endsAt: effect.durationMinutes
                            ? now + effect.durationMinutes * 60_000
                            : null,
                        blocksQuestions: effect.blocksQuestions,
                        requiresCompletion: effect.requiresCompletion,
                        completionClaim: null,
                        completedAt: null,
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
