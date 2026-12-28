// Wat een speler van het spel te zien krijgt.
import { cardText, resolveCastingCost, valueForSize } from "./content.ts";
import { type Game } from "./game-state.ts";
import {
    cardIdOf,
    curseHasSteps,
    handLimit,
    type LogEntry,
    type Round,
} from "./round.ts";

/** Een kaart zoals de verstoppers hem zien. */
const cardView = (game: Game, instance: string) => {
    const card = game.content?.cards.find((c) => c.id === cardIdOf(instance));
    return card
        ? {
              instance,
              id: card.id,
              type: card.type,
              title: card.title,
              text: cardText(card, game.size),
              effect: card.effect,
              /** Vaste tijdbonus in minuten voor deze spelgrootte. */
              bonusMinutes:
                  card.effect.kind === "time-bonus"
                      ? valueForSize(card.effect.minutes, game.size)
                      : undefined,
              cost: card.cost ?? null,
              castingCost: card.castingCost
                  ? resolveCastingCost(card.castingCost, game.size)
                  : null,
          }
        : { instance, id: cardIdOf(instance), type: "unknown", title: "?" };
};

/** Logregel voor een speler: gespeelde kaarten ziet iedereen, de rest alleen de verstoppers. */
const logView = (
    game: Game,
    { cards, played, ...entry }: LogEntry,
    showCards: boolean,
    hideCount = false,
) => ({
    ...entry,
    count: cards && !hideCount ? cards.length : null,
    cards: showCards && cards ? cards.map((c) => cardView(game, c)) : null,
    played: played ? cardView(game, played) : null,
});

/**
 * Wat de zoekers tijdens de ronde niet mogen weten over de hand van de
 * verstoppers: trekken, houden en weggooien, en het spelen van een curse
 * met een tussenstap (opdracht of dobbelsteen) tot de kosten betaald zijn.
 * Gespeelde kaarten zijn ook geheim, behalve een curse die ingaat.
 */
const secretFromSeekers = (round: Round, entry: LogEntry) => {
    if (entry.kind === "play") {
        // Welke kaart de verstoppers inzetten is geheim (veto, randomize en
        // move hebben een eigen logregel). Alleen een curse die echt ingaat
        // zien de zoekers.
        const curse = round.curses.find((c) => c.card === entry.played);
        return !curse || curseHasSteps(curse);
    }
    return (
        entry.kind === "time-trap" ||
        entry.kind === "draw" ||
        entry.kind === "keep" ||
        entry.kind === "discard"
    );
};

/**
 * Wat een speler van het spel te zien krijgt. Het deck ziet niemand; de hand
 * en de kaarten alleen het verstopteam. Verstoppers zien alleen gestelde
 * vragen, geen ontwerpen van de zoekers.
 */
export const viewFor = (game: Game, playerId: string, now = Date.now()) => {
    const { content, round, ...rest } = game;
    const player = game.players.find((p) => p.id === playerId);
    const hider = !!round && player?.teamId === round.hiderTeamId;
    const asked = new Set(round?.asked.map((q) => q.key) ?? []);
    // Zoekers: geen handgrootte, geen kaarten die nog gespeeld gaan worden.
    const hideHand = !hider && !!round && round.endedAt === null;
    return {
        ...rest,
        serverNow: now,
        role: !round ? null : hider ? "hider" : "seeker",
        messages: game.messages.filter(
            (m) => m.to === "all" || m.teamId === player?.teamId,
        ),
        rules: content?.rules ?? null,
        questions: hider
            ? (game.questions as any[]).filter((q) => asked.has(q?.key))
            : game.questions,
        round: round && {
            number: round.number,
            hiderTeamId: round.hiderTeamId,
            startedAt: round.startedAt,
            hidingEndsAt: round.hidingEndsAt,
            endedAt: round.endedAt,
            foundClaim: round.foundClaim,
            pendingKey: round.pendingKey,
            // Halve uploads (nog niet af) blijven bij de verstopper; de rest ziet alleen hoeveel.
            // De geloote plek van een foto-vraag verraadt de halte: alleen voor
            // de verstoppers, de zoekers zien hem na de ronde.
            asked: round.asked.map(({ photoParts, spot, ...q }) => ({
                ...q,
                ...(spot && (hider || round.endedAt !== null) ? { spot } : {}),
                ...(photoParts
                    ? {
                          photoGot: photoParts.length,
                          ...(hider ? { photoParts } : {}),
                      }
                    : {}),
            })),
            // Deck en aflegstapel verraden de handgrootte, dus ook die niet.
            deckCount: hideHand ? null : round.deck.length,
            discardCount: hideHand ? null : round.discard.length,
            handCount: hideHand ? null : round.hand.length,
            // Wat de zoekers weten: welke vragen uitgesloten zijn en hoeveel
            // vragen nog gratis zijn (de verstopper trekt dan geen kaarten).
            excludedSubjects: round.excludedSubjects,
            freeQuestions: round.freeQuestions,
            // Extra handruimte (een kaart) verraadt een gespeelde kaart.
            handLimit: content && !hideHand ? handLimit(content, round) : null,
            // Zoekers zien een curse pas als de casting cost betaald is.
            curses: round.curses
                .filter(
                    (curse) =>
                        !hideHand ||
                        (!curse.cost?.pending &&
                            !(curse.secret && !curse.secretTriggeredAt)),
                )
                .map((curse) => ({
                    ...curse,
                    // De geheime vraag kennen alleen de verstoppers.
                    secret: hider ? curse.secret : undefined,
                    cost:
                        hideHand && curse.cost
                            ? { ...curse.cost, discarded: undefined }
                            : curse.cost,
                    card: cardView(game, curse.card),
                })),
            // Time traps: de verstoppers zien ze allemaal; de zoekers alleen
            // de afgegane (halte en minuten), nooit een val die nog ligt.
            timeTraps: round.timeTraps
                .filter((t) => hider || round.endedAt !== null || t.triggeredAt)
                .map(({ card: _card, ...t }) => t),
            // Na een move zien de zoekers waar de verstoppers vandaan gingen.
            moves: round.moves.map(({ questions: _q, ...m }) => m),
            // De zoekers mogen niet weten dat de endgame loopt (pas na de ronde).
            endgameAt: hider || round.endedAt !== null ? round.endgameAt : null,
            // Verborgen voor zoekers tot de ronde voorbij is.
            hiderStop: hider || round.endedAt !== null ? round.hiderStop : null,
            hiderStart: hider ? round.hiderStart : null,
            hand: hider ? round.hand.map((c) => cardView(game, c)) : null,
            // Alleen met een "kaart uit het deck"-curse in de hand zien de verstoppers het deck.
            searchableDeck:
                hider &&
                round.hand.some((c) => {
                    const e = content?.cards.find(
                        (k) => k.id === cardIdOf(c),
                    )?.effect;
                    return e?.kind === "curse" && e.searchDeck;
                })
                    ? round.deck.map((c) => cardView(game, c))
                    : null,
            banUntil: round.banUntil,
            offer:
                !round.offer || hideHand
                    ? null
                    : {
                          keep: round.offer.keep,
                          count: round.offer.cards.length,
                          questionKey: round.offer.questionKey,
                          unlimitedBonus: round.offer.unlimitedBonus ?? false,
                          gamble: round.offer.gamble ?? null,
                          cards: hider
                              ? round.offer.cards.map((c) => cardView(game, c))
                              : null,
                      },
            log: round.log
                .filter(
                    (entry) =>
                        hider ||
                        round.endedAt !== null ||
                        (entry.kind !== "endgame" &&
                            entry.kind !== "endgame-end" &&
                            !secretFromSeekers(round, entry)),
                )
                .map((entry) => logView(game, entry, hider, hideHand)),
        },
        // Na een ronde is alles openbaar: hand en hele tijdlijn.
        results: game.results.map((result) => ({
            ...result,
            finalHand: result.finalHand.map((c) => cardView(game, c)),
            log: result.log.map((entry) => logView(game, entry, true)),
        })),
    };
};
