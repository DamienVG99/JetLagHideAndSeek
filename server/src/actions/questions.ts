// Vragen stellen en beantwoorden.

import type { ActionEnv } from "../game-state.ts";
import { type Game, type Player } from "../game-state.ts";
import { type Action } from "../game-schema.ts";
import {
    touch,
    requirePlayer,
    requireCanAsk,
    isHider,
    requireRound,
    requireHiderOf,
    requireOpenQuestion,
} from "../game-helpers.ts";
import {
    log,
    lateRules,
    mergeQuestions,
    activeMods,
    curseActive,
    isNoAnswer,
    modApplies,
    restrictingCurse,
    parseAnswer,
    questionSubject,
    requireQuestionAllowed,
    rerollCategories,
    type AskedQuestion,
    type Round,
} from "../round.ts";
import { type Rules, type WeatherMetric, valueForSize } from "../content.ts";
import { GameError } from "../errors.ts";
import { rollSpot } from "../randomize.ts";

/**
 * Rondt een antwoord af: antwoordtijd, kaarten trekken en loggen. `patch` past
 * de vraag in de kaart-app aan (niet bij foto-vragen); `photo` bewaart de foto.
 */
const finishAnswer = (
    game: Game,
    me: Player,
    asked: AskedQuestion,
    now: number,
    patch: ((question: any) => any) | null,
    photo?: AskedQuestion["photo"],
    extra: Partial<AskedQuestion> = {},
): Game => {
    const round = game.round!;
    const late = now > asked.deadline;
    const categoryRules =
        game.content!.rules.categories[
            asked.category as keyof Rules["categories"]
        ]!;
    // Te laat: volgens de regels geen kaarten voor dit antwoord.
    // Gratis vraag (curse): ook geen kaarten.
    const allMods = activeMods(round, now);
    const modFree = allMods.some((m) =>
        m.freeCategories?.includes(asked.category),
    );
    const free = round.freeQuestions > 0 || modFree;
    const noCards = free || (late && lateRules(game.content!.rules).noCards);
    // Een vraag die deze ronde al eerder gesteld is (zelfde soort en waarde)
    // levert dubbel zoveel kaarten op om te trekken en te houden.
    const repeated =
        !game.content!.expert &&
        !!asked.subject &&
        round.asked
            .slice(
                0,
                round.asked.findIndex((q) => q.key === asked.key),
            )
            .some(
                (q) => q.subject === asked.subject && !q.vetoed && !q.expired,
            );
    // (In Expert mode kan dat niet: vragen mogen daar niet opnieuw.)
    const factor = repeated ? 2 : 1;
    // Expert mode: een "nee" levert meer op (noDraw/noKeep).
    const noReward =
        !!extra.no &&
        categoryRules.noDraw !== undefined &&
        categoryRules.noKeep !== undefined;
    let draw = noReward ? categoryRules.noDraw! : categoryRules.draw;
    let keep = noReward ? categoryRules.noKeep! : categoryRules.keep;
    // Radar-curse: radarvragen mogen herhaald met een eigen beloning.
    const restricting = restrictingCurse(round, now);
    if (restricting?.repeatReward && asked.category === "radius") {
        draw = restricting.repeatReward.draw;
        keep = restricting.repeatReward.keep;
    }
    // Beloningswijzigingen van curses (extra trekken/houden, dobbelen, ...).
    const mods = allMods.filter((m) => modApplies(m, asked.category));
    draw += mods.reduce((n, m) => n + (m.extraDraw ?? 0), 0);
    keep += mods.reduce((n, m) => n + (m.extraKeep ?? 0), 0);
    const gamble = mods.find((m) => m.gamble)?.gamble;
    const unlimitedBonus = mods.some((m) => m.unlimitedBonusKeep);
    // Een misser tijdens een radar-curse telt niet als gesteld; een hit beëindigt hem.
    const radarMiss =
        !!restricting && asked.category === "radius" && extra.no === true;
    const radarHit =
        !!restricting && asked.category === "radius" && extra.no === false;
    // Vragenstop na elk "nee" (curse).
    const banMinutes = extra.no
        ? Math.max(
              0,
              ...round.curses
                  .filter((c) => curseActive(c, now))
                  .map((c) => c.banAfterNoMinutes ?? 0),
          )
        : 0;
    // Extra trekken (curse): meer getrokken, maar even veel te houden.
    const extraDraw = round.extraDraw?.left ? round.extraDraw.draw : 0;
    const drawn = noCards ? [] : round.deck.slice(0, draw * factor + extraDraw);
    let next: Round = {
        ...round,
        pendingKey: null,
        freeQuestions: modFree
            ? round.freeQuestions
            : Math.max(0, round.freeQuestions - 1),
        banUntil: banMinutes ? now + banMinutes * 60_000 : round.banUntil,
        curses: radarHit
            ? round.curses.map((c) =>
                  c.onlyCategories && curseActive(c, now)
                      ? { ...c, completedAt: now }
                      : c,
              )
            : round.curses,
        extraDraw:
            round.extraDraw && round.extraDraw.left > 1
                ? { ...round.extraDraw, left: round.extraDraw.left - 1 }
                : null,
        asked: round.asked.map((q) =>
            q.key === asked.key
                ? {
                      ...q,
                      answeredAt: now,
                      late,
                      ...(photo ? { photo } : {}),
                      ...(radarMiss ? { uncounted: true } : {}),
                      ...extra,
                  }
                : q,
        ),
        deck: round.deck.slice(drawn.length),
        offer: drawn.length
            ? {
                  cards: drawn,
                  keep: Math.min(keep * factor, drawn.length),
                  questionKey: asked.key,
                  ...(unlimitedBonus ? { unlimitedBonus: true } : {}),
                  ...(gamble ? { gamble } : {}),
              }
            : null,
    };
    next = log(next, {
        at: now,
        by: me.id,
        kind: "answer",
        questionKey: asked.key,
        late,
    });
    if (drawn.length) {
        next = log(next, { at: now, by: me.id, kind: "draw", cards: drawn });
    }
    return touch({
        ...game,
        questions: patch
            ? (game.questions as any[]).map((q) =>
                  q?.key === asked.key ? patch(q) : q,
              )
            : game.questions,
        round: next,
    });
};

/**
 * Beantwoordt de openstaande foto-vraag met een geüploade foto. Alleen de
 * server roept dit aan (na een geslaagde upload), niet via `applyAction`.
 */
export const answerPhoto = (
    game: Game,
    playerId: string,
    key: number,
    photo: NonNullable<AskedQuestion["photo"]>,
    now = Date.now(),
): Game => {
    const me = requirePlayer(game, playerId);
    const round = requireRound(game);
    requireHiderOf(game, me);
    const asked = requireOpenQuestion(round, key);
    if (asked.category !== "photo") {
        throw new GameError("Dit is geen foto-vraag");
    }
    const { proof, count } = photoRequirement(game, asked);
    const video = photo.type.startsWith("video/");
    if (video && proof === "photo") {
        throw new GameError("Deze vraag vraagt om een foto, geen video");
    }
    if (!video && proof === "video") {
        throw new GameError("Deze vraag vraagt om een video, geen foto");
    }
    const parts = [...(asked.photoParts ?? []), photo];
    if (parts.length < count) {
        return touch({
            ...game,
            round: {
                ...round,
                asked: round.asked.map((q) =>
                    q.key === key ? { ...q, photoParts: parts } : q,
                ),
            },
        });
    }
    const withParts: Game = {
        ...game,
        round: {
            ...round,
            asked: round.asked.map((q) => {
                if (q.key !== key) return q;
                const { photoParts: _parts, ...rest } = q;
                return parts.length > 1 ? { ...rest, photos: parts } : rest;
            }),
        },
    };
    return finishAnswer(withParts, me, asked, now, null, parts[0]);
};

/** Soort en aantal bestanden dat een foto-vraag vraagt (menu-vraag, anders 1 foto). */
export const photoRequirement = (game: Game, asked: AskedQuestion) => {
    const preset = asked.subject?.startsWith("photo:")
        ? game.content?.rules.questionMenu?.photo.find(
              (q) => `photo:${q.id}` === asked.subject,
          )
        : undefined;
    return {
        proof: preset?.proof ?? "photo",
        count: preset?.count ?? 1,
    };
};

export type QuestionAction = Extract<
    Action,
    {
        type:
            | "set-questions"
            | "ask-question"
            | "ask-photo"
            | "answer-question"
            | "ask-weather"
            | "answer-weather"
            | "cannot-answer";
    }
>;

/** Vragen stellen en beantwoorden. */
export const questionAction = (
    game: Game,
    me: Player,
    action: QuestionAction,
    ctx: ActionEnv,
): Game => {
    const { now } = ctx;
    switch (action.type) {
        case "set-questions": {
            const round = requireRound(game);
            if (isHider(game, me)) {
                throw new GameError(
                    "Verstoppers passen de vragen niet aan",
                    403,
                );
            }
            return touch({
                ...game,
                questions: mergeQuestions(
                    game.questions as any[],
                    action.questions as any[],
                    round,
                ),
            });
        }

        case "ask-question": {
            const round = requireRound(game);
            const content = game.content!;
            requireCanAsk(game, round, me, now);
            const question = (game.questions as any[]).find(
                (q) => q?.key === action.key,
            );
            if (!question) throw new GameError("Vraag niet gevonden", 404);
            if (round.asked.some((q) => q.key === action.key)) {
                throw new GameError("Deze vraag is al gesteld");
            }
            const category = String(question.id);
            if (category === "photo") {
                throw new GameError("Foto-vragen stel je met 'ask-photo'");
            }
            const categoryRules =
                content.rules.categories[
                    category as keyof typeof content.rules.categories
                ];
            if (!categoryRules) {
                throw new GameError("Geen regels voor {category}-vragen", 400, {
                    category,
                });
            }
            // Dezelfde vraag mag vaker: de verstopper krijgt dan gewoon opnieuw
            // kaarten. `subject` blijft bewaard voor het logboek en randomize.
            const subject = questionSubject(question);
            requireQuestionAllowed(round, category, subject, now, content);
            // Weer-vraag uit de kaart-app: soort en meting van de zoekers.
            const weather =
                category === "weather"
                    ? {
                          metric: question.data?.metric as WeatherMetric,
                          ...(typeof question.data?.value === "number"
                              ? {
                                    seekerValues: {
                                        [question.data.metric]:
                                            question.data.value,
                                    },
                                }
                              : {}),
                      }
                    : {};
            const asked: AskedQuestion = {
                key: action.key,
                category,
                subject,
                ...weather,
                askedBy: me.id,
                askedAt: now,
                deadline: now + categoryRules.answerMinutes * 60_000,
                answeredAt: null,
                late: false,
            };
            return touch({
                ...game,
                // Een gestelde vraag ligt vast.
                questions: (game.questions as any[]).map((q) =>
                    q?.key === action.key
                        ? { ...q, data: { ...q.data, drag: false } }
                        : q,
                ),
                round: log(
                    {
                        ...rerollCategories(round, content.rules, now, subject),
                        pendingKey: action.key,
                        asked: [...round.asked, asked],
                    },
                    {
                        at: now,
                        by: me.id,
                        kind: "ask",
                        questionKey: action.key,
                    },
                ),
            });
        }

        case "ask-photo": {
            const round = requireRound(game);
            requireCanAsk(game, round, me, now);
            const rules = game.content!.rules;
            const categoryRules = rules.categories.photo;
            if (!categoryRules) {
                throw new GameError(
                    "Foto-vragen staan niet in de regels van dit spel",
                );
            }
            if (!!action.text === !!action.question) {
                throw new GameError("Kies een foto-vraag of typ er een");
            }
            let text = action.text ?? "";
            let subject: string | null = null;
            let answerMinutes = categoryRules.answerMinutes;
            let spot: AskedQuestion["spot"];
            if (action.question) {
                const preset = rules.questionMenu?.photo.find(
                    (q) => q.id === action.question,
                );
                if (!preset) {
                    throw new GameError("Onbekende foto-vraag", 404);
                }
                subject = `photo:${preset.id}`;
                text = preset.text;
                spot = rollSpot(preset, game.size);
                if (preset.answerMinutes !== undefined) {
                    answerMinutes = valueForSize(
                        preset.answerMinutes,
                        game.size,
                    );
                }
            } else if (rules.questionMenu?.customPhoto === false) {
                throw new GameError(
                    "Zelf een foto-vraag typen staat uit: kies er een uit de lijst",
                );
            }
            requireQuestionAllowed(round, "photo", subject, now, game.content!);
            // Foto-vragen staan niet in de kaart-app; ze krijgen een eigen
            // (negatieve) sleutel, zodat ze nooit botsen met kaartvragen.
            const key = -(round.asked.filter((q) => q.key < 0).length + 1);
            const asked: AskedQuestion = {
                key,
                category: "photo",
                subject,
                text,
                askedBy: me.id,
                askedAt: now,
                deadline: now + answerMinutes * 60_000,
                answeredAt: null,
                late: false,
                ...(spot ? { spot } : {}),
            };
            return touch({
                ...game,
                round: log(
                    {
                        ...rerollCategories(round, rules, now, subject),
                        pendingKey: key,
                        asked: [...round.asked, asked],
                    },
                    { at: now, by: me.id, kind: "ask", questionKey: key },
                ),
            });
        }

        case "answer-question": {
            const round = requireRound(game);
            requireHiderOf(game, me);
            const asked = requireOpenQuestion(round, action.key);
            if (asked.category === "photo") {
                throw new GameError(
                    "Een foto-vraag beantwoord je met een foto",
                );
            }
            if (asked.category === "weather") {
                throw new GameError(
                    "Een weer-vraag beantwoord je met 'answer-weather'",
                );
            }
            const { field, value } = parseAnswer(asked.category, action.answer);
            return finishAnswer(
                game,
                me,
                asked,
                now,
                (q) => ({
                    ...q,
                    data: {
                        ...q.data,
                        [field]: value,
                        hidden: false,
                        drag: false,
                    },
                }),
                undefined,
                { no: isNoAnswer(asked.category, value) },
            );
        }

        case "ask-weather": {
            const round = requireRound(game);
            requireCanAsk(game, round, me, now);
            const content = game.content!;
            const categoryRules = content.rules.categories.weather;
            if (!categoryRules) {
                throw new GameError(
                    "Weer-vragen staan niet in de regels van dit spel",
                );
            }
            const menu = content.rules.questionMenu?.weather ?? [];
            if (menu.length && !menu.some((q) => q.metric === action.metric)) {
                throw new GameError("Deze weer-vraag staat niet in het menu");
            }
            const subject = `weather:${action.metric}`;
            requireQuestionAllowed(round, "weather", subject, now, content);
            // Net als foto-vragen: eigen (negatieve) sleutel, los van de kaart-app.
            const key = -(round.asked.filter((q) => q.key < 0).length + 1);
            const asked: AskedQuestion = {
                key,
                category: "weather",
                subject,
                metric: action.metric,
                ...(action.values ? { seekerValues: action.values } : {}),
                ...(action.grid ? { weatherGrid: action.grid } : {}),
                ...(action.at ? { weatherAt: action.at } : {}),
                askedBy: me.id,
                askedAt: now,
                deadline: now + categoryRules.answerMinutes * 60_000,
                answeredAt: null,
                late: false,
            };
            return touch({
                ...game,
                round: log(
                    {
                        ...rerollCategories(round, content.rules, now, subject),
                        pendingKey: key,
                        asked: [...round.asked, asked],
                    },
                    { at: now, by: me.id, kind: "ask", questionKey: key },
                ),
            });
        }

        case "cannot-answer": {
            const round = requireRound(game);
            requireHiderOf(game, me);
            const asked = requireOpenQuestion(round, action.key);
            if (
                round.endgameAt === null ||
                !game.content!.rules.expert?.endgame?.cannotAnswer ||
                !game.content!.expert
            ) {
                throw new GameError(
                    "'Kan niet beantwoorden' kan alleen in de endgame van Expert mode",
                );
            }
            // Telt als een geldig antwoord: de verstoppers krijgen gewoon kaarten.
            return finishAnswer(game, me, asked, now, null, undefined, {
                cannotAnswer: true,
            });
        }

        case "answer-weather": {
            const round = requireRound(game);
            requireHiderOf(game, me);
            const asked = requireOpenQuestion(round, action.key);
            if (asked.category !== "weather") {
                throw new GameError("Dit is geen weer-vraag");
            }
            // Met waarden van beide kanten bepaalt de server het antwoord;
            // bij gelijke of ontbrekende waarden kiest de verstopper zelf.
            const seekers = asked.seekerValues?.[asked.metric!];
            const hiders = action.values?.[asked.metric as WeatherMetric];
            let weather = action.answer;
            if (
                seekers !== undefined &&
                hiders !== undefined &&
                seekers !== hiders
            ) {
                weather = hiders > seekers ? "higher" : "lower";
            }
            if (!weather) {
                throw new GameError("Kies hoger of lager");
            }
            return finishAnswer(
                game,
                me,
                asked,
                now,
                // Het antwoord komt in de vraag op de kaart van de zoekers, zoals
                // bij de andere vragen. Sluit de zone de verstopper uit, dan
                // tekenen we hem niet (verborgen).
                (q) => ({
                    ...q,
                    data: {
                        ...q.data,
                        higher: weather === "higher",
                        hidden: action.zoneOk === false,
                        drag: false,
                    },
                }),
                undefined,
                {
                    weather,
                    ...(action.values ? { hiderValues: action.values } : {}),
                    ...(action.zoneOk === false
                        ? { weatherGrid: undefined }
                        : {}),
                },
            );
        }
    }
};
