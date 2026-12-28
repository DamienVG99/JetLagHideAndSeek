// Kaarten: houden, weggooien en spelen.

import { randomInt } from "node:crypto";

import type { ActionEnv } from "../game-state.ts";
import { type Game, type Player } from "../game-state.ts";
import { type Action } from "../game-schema.ts";
import {
    curseDurationMinutes,
    cursePenaltyMinutes,
    resolveCastingCost,
    valueForSize,
} from "../content.ts";
import { touch, newId, requireRound, requireHiderOf } from "../game-helpers.ts";
import {
    cardIdOf,
    handLimit,
    isSeeking,
    log,
    moveActive,
    questionSubject,
    type Round,
    rollDisabledCategory,
    triggerTrap,
} from "../round.ts";
import { distanceMeters, zoneMeters } from "../endgame.ts";
import { LOCK_GPS_SLACK_M } from "./round.ts";
import {
    pickPhotoQuestion,
    rollSpot,
    pickWeatherMetric,
    pickThermometerDistanceKm,
    pickRandomQuestion,
    serverPicks,
} from "../randomize.ts";
import { GameError } from "../errors.ts";
import type { CurseCost } from "../round.ts";

/** Twee haltes zo dicht bij elkaar tellen als dezelfde halte (meters). */
const TRAP_SAME_STOP_M = 30;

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
    if (
        effect.kind === "time-bonus" ||
        effect.kind === "time-bonus-percent" ||
        effect.kind === "time-bonus-random"
    ) {
        throw new GameError(
            "Een tijdbonus speel je niet: hij telt als hij aan het eind in je hand zit",
        );
    }

    if (card.noEndgame && round.endgameAt !== null) {
        throw new GameError("Deze kaart kun je niet in de endgame spelen");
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

    // Curse die vragen uitsluit: de verstoppers kiezen er nu zoveel.
    const excluded = [...new Set(action.excluded)];
    if (effect.kind === "curse" && effect.excludeQuestions) {
        if (excluded.length !== effect.excludeQuestions) {
            throw new GameError(
                "Kies precies {n} vragen om uit te sluiten",
                400,
                { n: effect.excludeQuestions },
            );
        }
        const categories = excluded.map((s) => s.split(":")[0]);
        if (new Set(categories).size !== excluded.length) {
            throw new GameError("Kies vragen uit verschillende categorieën");
        }
        if (excluded.some((s) => round.asked.some((q) => q.subject === s))) {
            throw new GameError("Een van die vragen is al gesteld");
        }
    } else if (excluded.length) {
        throw new GameError("Deze curse sluit geen vragen uit");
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
    } else if (castingCost?.kind === "discard-bonus-minutes") {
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
        const total = castingDiscard.reduce((sum, c) => {
            const k = content.cards.find((x) => x.id === cardIdOf(c));
            return (
                sum +
                (k?.effect.kind === "time-bonus"
                    ? valueForSize(k.effect.minutes, game.size)
                    : NaN)
            );
        }, 0);
        if (!(total >= castingCost.minutes)) {
            throw new GameError(
                "Kies tijdbonussen die samen minstens {minutes} minuten waard zijn",
                400,
                { minutes: castingCost.minutes },
            );
        }
        curseCost = {
            kind: "discard",
            pending: false,
            discarded: castingDiscard.length,
        };
    } else if (castingDiscard.length) {
        throw new GameError("Deze curse heeft geen kaarten als casting cost");
    } else if (castingCost?.kind === "discard-random") {
        const pool = round.hand.filter(
            (c) => c !== action.card && !discard.includes(c),
        );
        if (pool.length < castingCost.count) {
            throw new GameError("Je hebt te weinig kaarten om weg te gooien");
        }
        for (let i = pool.length - 1; i > 0; i--) {
            const j = randomInt(i + 1);
            [pool[i], pool[j]] = [pool[j], pool[i]];
        }
        handDiscard = pool.slice(0, castingCost.count);
        curseCost = {
            kind: "discard",
            pending: false,
            discarded: handDiscard.length,
        };
    } else if (castingCost?.kind === "reduce-hand") {
        curseCost = { kind: "discard", pending: false, discarded: 0 };
    } else if (castingCost?.kind === "questions-answered") {
        const answered = round.asked.filter(
            (q) => q.answeredAt !== null && !q.vetoed && !q.expired,
        ).length;
        if (answered < castingCost.min) {
            throw new GameError(
                "Er moeten eerst {min} vragen beantwoord zijn (nu {answered})",
                400,
                { min: castingCost.min, answered },
            );
        }
        curseCost = { kind: "discard", pending: false, discarded: 0 };
    } else if (castingCost?.kind === "discard-hand") {
        const except = castingCost.except;
        handDiscard = round.hand.filter(
            (c) =>
                c !== action.card &&
                !discard.includes(c) &&
                (!except ||
                    content.cards.find((k) => k.id === cardIdOf(c))?.type !==
                        except),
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
            ...(castingCost.text !== undefined
                ? { text: castingCost.text }
                : {}),
            ...(castingCost.minDistanceKm !== undefined
                ? { minDistanceKm: castingCost.minDistanceKm }
                : {}),
            ...(castingCost.maxDistanceKm !== undefined
                ? { maxDistanceKm: castingCost.maxDistanceKm }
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
    // Move: de hele hand gaat weg, ook wat je als kosten had gekozen.
    if (effect.kind === "move") {
        if (!content.rules.move && !card.variables?.move) {
            throw new GameError(
                "De move-tijd staat niet in de regels (rules.json)",
            );
        }
        if (round.endgameAt !== null) {
            throw new GameError("In de endgame kun je niet meer verhuizen");
        }
        if (!isSeeking(round, now)) {
            throw new GameError(
                "Verhuizen kan pas als de verstoptijd voorbij is",
            );
        }
        if (moveActive(round, now)) {
            throw new GameError("Je bent al aan het verhuizen");
        }
        if (round.pendingKey !== null) {
            throw new GameError("Beantwoord eerst de openstaande vraag");
        }
        if (round.offer) {
            throw new GameError(
                "Kies eerst welke kaarten je houdt van de vorige vraag",
            );
        }
        handDiscard = round.hand.filter(
            (c) => c !== action.card && !discard.includes(c),
        );
    }
    const allDiscard = [...discard, ...castingDiscard, ...handDiscard];

    // Expert-curses: keuzes bij het spelen en of de hand daarna past.
    const cursePlay = effect.kind === "curse" ? effect : null;
    let chosenCategory: string | undefined;
    if (cursePlay?.rewardMods?.some((m) => m.chooseCategory)) {
        chosenCategory = action.category;
        if (
            !chosenCategory ||
            !content.rules.categories[chosenCategory as "radius"]
        ) {
            throw new GameError("Kies een vraagcategorie");
        }
    }
    if (cursePlay?.secretQuestion) {
        if (!action.secret) throw new GameError("Kies een geheime vraag");
        if (round.asked.some((q) => q.subject === action.secret)) {
            throw new GameError("Die vraag is al gesteld");
        }
    }
    if (cursePlay?.searchDeck) {
        if (!action.target || !round.deck.includes(action.target)) {
            throw new GameError("Kies een kaart uit het deck");
        }
    }
    if (cursePlay) {
        const reduceBy =
            castingCost?.kind === "reduce-hand" ? castingCost.by : 0;
        const bonusNow = (cursePlay.handBonus ?? 0) - reduceBy;
        const handAfter =
            round.hand.length -
            1 -
            allDiscard.length +
            (cursePlay.searchDeck ? 1 : 0);
        const limitAfter = handLimit(content, round) + bonusNow;
        if (handAfter > limitAfter) {
            throw new GameError(
                "Daarna zou je hand te vol zijn (max {max}). Gooi eerst kaarten weg.",
                400,
                { max: limitAfter },
            );
        }
    }

    const pending = round.asked.find((q) => q.key === round.pendingKey);
    if ((effect.kind === "veto" || effect.kind === "randomize") && !pending) {
        throw new GameError("Er staat geen vraag open");
    }
    // Weer-vraag: een andere, nog niet gestelde soort (vooraf kiezen).
    const weatherPick =
        effect.kind === "randomize" && pending!.category === "weather"
            ? pickWeatherMetric(content.rules, round, pending!.subject)
            : null;
    if (effect.kind === "randomize" && pending!.category === "weather") {
        if (!weatherPick) {
            throw new GameError(
                "Er is geen andere, nog niet gestelde weer-vraag",
            );
        }
    }
    // Foto-vraag: een andere, nog niet gestelde vaste foto-vraag (vooraf
    // kiezen, zodat een mislukte keuze geen kaarten kost).
    const photoPick =
        effect.kind === "randomize" && pending!.category === "photo"
            ? pickPhotoQuestion(content.rules, round, pending!.subject)
            : null;
    if (effect.kind === "randomize" && pending!.category === "photo") {
        if (!photoPick) {
            throw new GameError(
                "Er is geen andere, nog niet gestelde foto-vraag",
            );
        }
    }

    // Thermometer: de zoekers beginnen opnieuw met een andere afstand.
    const thermoKm =
        effect.kind === "randomize" && pending!.category === "thermometer"
            ? pickThermometerDistanceKm(
                  content.rules,
                  game.size ?? "medium",
                  (
                      (game.questions as any[]).find(
                          (q) => q?.key === pending!.key,
                      )?.data as any
                  )?.travelKm,
              )
            : null;
    if (
        effect.kind === "randomize" &&
        pending!.category === "thermometer" &&
        thermoKm === null
    ) {
        throw new GameError(
            "Er is geen andere thermometerafstand in het vragenmenu",
        );
    }

    // Time trap: alleen op een halte binnen het verstopgebied, één per halte.
    if (effect.kind === "time-trap") {
        const station = action.station;
        if (!station) throw new GameError("Kies de halte voor de time trap");
        if (!isSeeking(round, now)) {
            throw new GameError(
                "Een time trap leggen kan pas als de verstoptijd voorbij is",
            );
        }
        const radius = zoneMeters(game);
        if (radius !== null) {
            const away = distanceMeters(station.from, station);
            if (away > radius + LOCK_GPS_SLACK_M) {
                throw new GameError(
                    "Je zit {away} m van {stop}, buiten het verstopgebied van {radius} m. Een time trap ligt alleen op een halte waar je kunt verstoppen.",
                    409,
                    {
                        away: Math.round(away),
                        stop: station.name,
                        radius: Math.round(radius),
                    },
                );
            }
        }
        if (
            round.timeTraps.some(
                (t) =>
                    t.triggeredAt === null &&
                    distanceMeters(t, station) <= TRAP_SAME_STOP_M,
            )
        ) {
            throw new GameError("Op deze halte ligt al een time trap");
        }
    } else if (action.station) {
        throw new GameError("Alleen een time trap hoort bij een halte");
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
            if (thermoKm !== null) {
                // De vraag staat weer open voor de zoekers: nieuwe afstand,
                // startpunt en eindpunt leggen ze opnieuw vast.
                questions = questions.map((q) => {
                    if (q?.key !== pending!.key) return q;
                    const { startedAt, ...data } = q.data ?? {};
                    // Lobby-keuze: startpunt behouden, of opnieuw beginnen.
                    if (game.options.thermometerKeepStart) {
                        return {
                            ...q,
                            data: { ...data, startedAt, travelKm: thermoKm },
                        };
                    }
                    return {
                        ...q,
                        data: {
                            ...data,
                            travelKm: thermoKm,
                            latB: data.latA,
                            lngB: data.lngA,
                            drag: true,
                        },
                    };
                });
                round = log(
                    {
                        ...round,
                        pendingKey: null,
                        asked: round.asked.filter(
                            (q) => q.key !== pending!.key,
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
            if (weatherPick) {
                // Een weer-vraag uit de kaart-app krijgt de nieuwe soort; de
                // oude meting en zone horen daar niet meer bij.
                questions = questions.map((q) =>
                    q?.key === pending!.key && q.id === "weather"
                        ? {
                              ...q,
                              data: {
                                  ...q.data,
                                  metric: weatherPick,
                                  value: undefined,
                                  grid: undefined,
                                  hidden: true,
                                  drag: false,
                              },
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
                                      subject: `weather:${weatherPick}`,
                                      metric: weatherPick,
                                      askedAt: now,
                                      deadline:
                                          now +
                                          content.rules.categories.weather!
                                              .answerMinutes *
                                              60_000,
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
            if (photoPick) {
                const answerMinutes =
                    photoPick.answerMinutes !== undefined
                        ? valueForSize(photoPick.answerMinutes, game.size)
                        : content.rules.categories.photo!.answerMinutes;
                round = log(
                    {
                        ...round,
                        asked: round.asked.map((q) =>
                            q.key === pending!.key
                                ? {
                                      ...q,
                                      randomized: true,
                                      subject: `photo:${photoPick.id}`,
                                      text: photoPick.text,
                                      spot: rollSpot(photoPick, game.size),
                                      askedAt: now,
                                      deadline: now + answerMinutes * 60_000,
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
            const original = questions.find((q) => q?.key === pending!.key);
            // Radius en thermometer kiest de server; de rest stuurt de app mee.
            let consumed: number | undefined;
            let replacement: any = action.question;
            if (serverPicks(pending!.category)) {
                const picked = pickRandomQuestion(
                    content.rules,
                    questions,
                    round,
                    pending!.key,
                );
                if (!picked) {
                    throw new GameError(
                        "Er is geen andere, nog niet gestelde vraag in deze categorie",
                    );
                }
                replacement = picked.question;
                consumed = picked.consumed;
            }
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
            // Het moet een andere, nog niet gestelde vraag zijn.
            const subject = questionSubject(replacement);
            if (
                subject?.includes("undefined") ||
                (subject &&
                    (subject === questionSubject(original) ||
                        round.asked.some(
                            (q) =>
                                q.key !== pending!.key && q.subject === subject,
                        )))
            ) {
                throw new GameError(
                    "De vervangende vraag moet een andere, nog niet gestelde vraag zijn",
                );
            }
            questions = questions
                .filter((q) => q?.key !== consumed)
                .map((q) =>
                    q?.key === pending!.key
                        ? {
                              ...replacement,
                              data: { ...replacement.data, drag: false },
                          }
                        : q,
                );
            const categoryRules =
                content.rules.categories[
                    pending!.category as keyof typeof content.rules.categories
                ]!;
            round = log(
                {
                    ...round,
                    asked: round.asked.map((q) =>
                        q.key === pending!.key
                            ? {
                                  ...q,
                                  randomized: true,
                                  // De oorspronkelijke vraag telt niet als gesteld.
                                  subject,
                                  // De nieuwe vraag wordt nu gesteld: antwoordtijd begint opnieuw.
                                  askedAt: now,
                                  deadline:
                                      now +
                                      categoryRules.answerMinutes * 60_000,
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

        case "expand-hand": {
            // Eerst de limiet omhoog, dan trekken: de nieuwe kaart past erbij.
            round = {
                ...round,
                handLimitBonus: round.handLimitBonus + effect.extra,
            };
            const drawn = round.deck.slice(0, effect.draw);
            if (drawn.length) {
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
            }
            break;
        }

        case "time-trap": {
            const station = action.station!;
            round = log(
                {
                    ...round,
                    timeTraps: [
                        ...round.timeTraps,
                        {
                            id: newId(),
                            card: action.card,
                            lat: station.lat,
                            lng: station.lng,
                            name: station.name,
                            placedAt: now,
                            triggeredAt: null,
                            minutes: null,
                        },
                    ],
                },
                { at: now, by: me.id, kind: "time-trap" },
            );
            break;
        }

        case "move": {
            // Verstoptijd staat stil en de zoekers wachten tot de klok om is.
            // De oude halte wordt aan de zoekers getoond; de nieuwe moet weer
            // op een halte vastgezet worden.
            // Het getal `{move}` van de kaart (per spelgrootte) gaat voor
            // `move.minutes` uit rules.json: één plek is genoeg.
            const minutes = valueForSize(
                (card.variables?.move ?? content.rules.move!.minutes)!,
                game.size,
            );
            // Technisch begint de zoektocht opnieuw: alle eerder gestelde
            // vragen (en hun uitsluitingen op de kaart) vervallen. Ze blijven
            // in het logboek en bij de rondeverslagen.
            const live = round.asked.filter((q) => !q.expired);
            const keys = new Set(live.map((q) => q.key));
            const archived = questions.filter((q) => keys.has(q?.key));
            questions = questions.filter((q) => !keys.has(q?.key));
            round = log(
                {
                    ...round,
                    asked: round.asked.map((q) =>
                        keys.has(q.key) ? { ...q, expired: true } : q,
                    ),
                    moves: [
                        ...round.moves,
                        {
                            at: now,
                            endsAt: now + minutes * 60_000,
                            from: round.hiderStop,
                            questions: archived,
                        },
                    ],
                    hiderStop: null,
                },
                { at: now, by: me.id, kind: "move" },
            );
            break;
        }

        case "curse": {
            const curseMinutes = curseDurationMinutes(card, game.size);
            const penaltyMinutes = cursePenaltyMinutes(card, game.size);
            const size = game.size;
            const reduceBy =
                castingCost?.kind === "reduce-hand" ? castingCost.by : 0;
            const types = effect.deckOnly;
            const typeOf = (c: string) =>
                content.cards.find((k) => k.id === cardIdOf(c))?.type;
            let deck = round.deck;
            let hand = round.hand;
            if (effect.searchDeck && action.target) {
                hand = [...hand, action.target];
                deck = deck.filter((c) => c !== action.target);
            }
            if (types) deck = deck.filter((c) => types.includes(typeOf(c)!));
            const mods = (effect.rewardMods ?? []).map((m) => ({
                categories: m.chooseCategory ? [chosenCategory!] : m.categories,
                excludeCategories: m.excludeCategories,
                extraDraw: m.extraDraw,
                extraKeep: m.extraKeep,
                unlimitedBonusKeep: m.unlimitedBonusKeep,
                gamble: m.gamble,
                freeCategories: m.freeCategories,
            }));
            const lasting =
                effect.banAfterNo ||
                mods.length ||
                effect.onlyCategories ||
                effect.perStation ||
                effect.secretQuestion ||
                effect.resolution;
            round = {
                ...round,
                deck,
                hand,
                handLimitBonus:
                    round.handLimitBonus + (effect.handBonus ?? 0) - reduceBy,
                freeQuestions:
                    round.freeQuestions + (effect.freeQuestions ?? 0),
                extraDraw: effect.extraDraw
                    ? {
                          left:
                              (round.extraDraw?.left ?? 0) +
                              effect.extraDraw.questions,
                          draw: Math.max(
                              round.extraDraw?.draw ?? 0,
                              effect.extraDraw.draw,
                          ),
                      }
                    : round.extraDraw,
                excludedSubjects: [...round.excludedSubjects, ...excluded],
                curses: [
                    ...round.curses,
                    {
                        id: newId(),
                        card: action.card,
                        playedBy: me.id,
                        playedAt: now,
                        // Met een opdracht als casting cost gaat de tijd pas in na het bewijs.
                        endsAt:
                            curseMinutes && !curseCost?.pending
                                ? now + curseMinutes * 60_000
                                : null,
                        // Een curse die de hele ronde de vragen beperkt, blijft zichtbaar.
                        ...(effect.untilEndOfRound ||
                        (lasting && !curseMinutes) ||
                        ((effect.randomDisabledCategory ||
                            effect.excludeQuestions) &&
                            !curseMinutes)
                            ? { untilRoundEnd: true }
                            : {}),
                        ...(effect.randomDisabledCategory
                            ? {
                                  randomCategory: true,
                                  disabledCategory: rollDisabledCategory(
                                      content.rules,
                                  ),
                              }
                            : {}),
                        ...(penaltyMinutes
                            ? { penaltyMinutes, penaltyAt: null }
                            : {}),
                        ...(chosenCategory ? { chosenCategory } : {}),
                        ...(effect.secretQuestion
                            ? {
                                  secret: action.secret,
                                  secretMinutes: valueForSize(
                                      effect.secretQuestion.minutes,
                                      size,
                                  ),
                                  secretTriggeredAt: null,
                              }
                            : {}),
                        ...(effect.banAfterNo
                            ? {
                                  banAfterNoMinutes: valueForSize(
                                      effect.banAfterNo,
                                      size,
                                  ),
                              }
                            : {}),
                        ...(effect.resolution
                            ? {
                                  resolution: {
                                      failBanMinutes:
                                          effect.resolution.failBanMinutes &&
                                          valueForSize(
                                              effect.resolution.failBanMinutes,
                                              size,
                                          ),
                                      failDraw: effect.resolution.failDraw,
                                      failKeep: effect.resolution.failKeep,
                                  },
                              }
                            : {}),
                        ...(effect.onlyCategories
                            ? {
                                  onlyCategories: effect.onlyCategories,
                                  ...(effect.repeatReward
                                      ? { repeatReward: effect.repeatReward }
                                      : {}),
                              }
                            : {}),
                        ...(mods.length ? { mods } : {}),
                        ...(effect.perStation
                            ? { perStation: effect.perStation }
                            : {}),
                        blocksQuestions: effect.blocksQuestions,
                        requiresCompletion: effect.requiresCompletion,
                        completionClaim: null,
                        completionProof: effect.completionProof ?? "none",
                        completedAt: null,
                        cost: curseCost
                            ? {
                                  ...curseCost,
                                  ...(curseMinutes
                                      ? { durationMinutes: curseMinutes }
                                      : {}),
                              }
                            : null,
                    },
                ],
            };
            break;
        }
    }
    return { round, questions };
};

export type CardAction = Extract<
    Action,
    {
        type:
            | "keep-cards"
            | "gamble-roll"
            | "discard-card"
            | "play-card"
            | "time-trap-trigger"
            | "time-trap-dispute"
            | "time-trap-revert"
            | "time-trap-reject";
    }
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
            // Onbeperkt tijdbonussen houden telt samen als één gehouden kaart.
            const isBonus = (c: string) =>
                game.content!.cards.find((k) => k.id === cardIdOf(c))?.type ===
                "time-bonus";
            const effective = offer.unlimitedBonus
                ? keep.filter((c) => !isBonus(c)).length +
                  (keep.some(isBonus) ? 1 : 0)
                : keep.length;
            if (effective !== offer.keep) {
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

        case "gamble-roll": {
            // Expert-curse: na het antwoord mag er gedobbeld worden.
            const round = requireRound(game);
            requireHiderOf(game, me);
            const offer = round.offer;
            if (!offer?.gamble || offer.gamble.rolled !== undefined) {
                throw new GameError("Er valt niets te dobbelen");
            }
            const roll = randomInt(offer.gamble.sides) + 1;
            const gamble = { ...offer.gamble, rolled: roll };
            if (roll >= offer.gamble.threshold) {
                // Dubbel: evenveel kaarten erbij, dubbel zoveel houden.
                const more = round.deck.slice(0, offer.cards.length);
                const cards = [...offer.cards, ...more];
                return touch({
                    ...game,
                    round: log(
                        {
                            ...round,
                            deck: round.deck.slice(more.length),
                            offer: {
                                ...offer,
                                cards,
                                keep: Math.min(offer.keep * 2, cards.length),
                                gamble,
                            },
                        },
                        { at: now, by: me.id, kind: "draw", cards: more },
                    ),
                });
            }
            // Niets: alles gaat naar de aflegstapel.
            return touch({
                ...game,
                round: log(
                    {
                        ...round,
                        discard: [...round.discard, ...offer.cards],
                        offer: null,
                    },
                    { at: now, by: me.id, kind: "discard", cards: offer.cards },
                ),
            });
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

        case "time-trap-trigger": {
            const round = requireRound(game);
            requireHiderOf(game, me);
            const trap = round.timeTraps.find((t) => t.id === action.trapId);
            if (!trap) throw new GameError("Onbekende time trap");
            if (trap.triggeredAt !== null) {
                throw new GameError("Deze time trap is al afgegaan");
            }
            if (!isSeeking(round, now) || round.endedAt !== null) {
                throw new GameError("De ronde loopt niet");
            }
            return touch({
                ...game,
                round: triggerTrap(game, round, trap.id, now, me.id),
            });
        }

        case "time-trap-dispute": {
            const round = requireRound(game);
            if (me.teamId === round.hiderTeamId) {
                throw new GameError("Alleen zoekers melden dit", 403);
            }
            const trap = round.timeTraps.find((t) => t.id === action.trapId);
            if (!trap || trap.triggeredAt === null || round.endedAt !== null) {
                throw new GameError("Deze time trap is niet afgegaan");
            }
            return touch({
                ...game,
                round: log(
                    {
                        ...round,
                        timeTraps: round.timeTraps.map((t) =>
                            t.id === trap.id ? { ...t, disputedAt: now } : t,
                        ),
                    },
                    { at: now, by: me.id, kind: "time-trap-dispute" },
                ),
            });
        }

        case "time-trap-reject": {
            const round = requireRound(game);
            requireHiderOf(game, me);
            const trap = round.timeTraps.find((t) => t.id === action.trapId);
            if (!trap?.disputedAt || round.endedAt !== null) {
                throw new GameError("Er is geen melding van de zoekers");
            }
            return touch({
                ...game,
                round: log(
                    {
                        ...round,
                        timeTraps: round.timeTraps.map((t) =>
                            t.id === trap.id ? { ...t, disputedAt: null } : t,
                        ),
                    },
                    { at: now, by: me.id, kind: "time-trap-rejected" },
                ),
            });
        }

        case "time-trap-revert": {
            const round = requireRound(game);
            requireHiderOf(game, me);
            const trap = round.timeTraps.find((t) => t.id === action.trapId);
            if (!trap || trap.triggeredAt === null || round.endedAt !== null) {
                throw new GameError("Deze time trap is niet afgegaan");
            }
            const card = game.content?.cards.find(
                (c) => c.id === cardIdOf(trap.card),
            );
            const rearm =
                card?.effect.kind === "time-trap"
                    ? card.effect.rearmAfterMinutes
                    : 0;
            return touch({
                ...game,
                round: log(
                    {
                        ...round,
                        timeTraps: round.timeTraps.map((t) =>
                            t.id === trap.id
                                ? {
                                      ...t,
                                      triggeredAt: null,
                                      minutes: null,
                                      disputedAt: null,
                                      pausedUntil: now + rearm * 60_000,
                                  }
                                : t,
                        ),
                    },
                    { at: now, by: me.id, kind: "time-trap-reverted" },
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
