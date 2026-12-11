// Spelstand en de acties die spelers mogen doen. De server is de scheidsrechter:
// elke actie wordt hier gecontroleerd voordat de stand verandert.
import { randomBytes, randomInt } from "node:crypto";

import { z } from "zod";

import type { Content, Rules } from "./content.ts";
import { GameError } from "./errors.ts";
import {
    type GameContent,
    cardIdOf,
    handLimit,
    isSeeking,
    log,
    mergeQuestions,
    newRound,
    parseAnswer,
    questionSubject,
    type Round,
    type RoundResult,
} from "./round.ts";

export { GameError };

export type Player = { id: string; name: string; teamId: string | null };
export type Team = { id: string; name: string };

export type Game = {
    code: string;
    createdAt: number;
    updatedAt: number;
    /** Telt op bij elke wijziging. */
    version: number;
    status: "lobby" | "playing";
    hostId: string;
    players: Player[];
    teams: Team[];
    hiderTeamId: string | null;
    /** Speelgebied zoals de kaart-app het opslaat (regio's of polygoon). */
    map: unknown;
    /** Vragen zoals de kaart-app ze opslaat. */
    questions: unknown[];
    /** Kaarten en regels vanaf de start van het spel. */
    content: GameContent | null;
    round: Round | null;
    results: RoundResult[];
};

/** Wat applyAction van de server nodig heeft. */
export type ActionContext = { content?: Content; now?: number };

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const newGameCode = () =>
    Array.from(
        { length: 6 },
        () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)],
    ).join("");
export const normalizeCode = (code: string) =>
    code.toUpperCase().replace(/[^A-Z0-9]/g, "");

const newId = () => randomBytes(6).toString("base64url");

const name = z.string().trim().min(1).max(40);
const MAX_JSON_BYTES = 1_000_000;
const json = z
    .unknown()
    .refine(
        (v) => JSON.stringify(v ?? null).length <= MAX_JSON_BYTES,
        "te groot",
    );

export const actionSchema = z.discriminatedUnion("type", [
    z.object({ type: z.literal("rename-self"), name }),
    z.object({ type: z.literal("create-team"), name }),
    z.object({ type: z.literal("rename-team"), teamId: z.string(), name }),
    z.object({ type: z.literal("delete-team"), teamId: z.string() }),
    z.object({
        type: z.literal("join-team"),
        teamId: z.string().nullable(),
    }),
    z.object({
        type: z.literal("move-player"),
        playerId: z.string(),
        teamId: z.string().nullable(),
    }),
    z.object({ type: z.literal("remove-player"), playerId: z.string() }),
    z.object({ type: z.literal("make-host"), playerId: z.string() }),
    z.object({
        type: z.literal("set-hider-team"),
        teamId: z.string().nullable(),
    }),
    z.object({ type: z.literal("start") }),
    z.object({ type: z.literal("back-to-lobby") }),
    z.object({ type: z.literal("set-map"), map: json }),
    z.object({
        type: z.literal("set-questions"),
        questions: z.array(z.unknown()).max(500).and(json),
    }),
    z.object({ type: z.literal("ask-question"), key: z.number() }),
    z.object({
        type: z.literal("answer-question"),
        key: z.number(),
        answer: json,
    }),
    z.object({
        type: z.literal("keep-cards"),
        cards: z.array(z.string()).max(50),
    }),
    z.object({ type: z.literal("discard-card"), card: z.string() }),
    z.object({ type: z.literal("claim-found") }),
    z.object({ type: z.literal("confirm-found") }),
    z.object({ type: z.literal("reject-found") }),
    z.object({
        type: z.literal("next-round"),
        hiderTeamId: z.string().optional(),
    }),
]);
export type Action = z.infer<typeof actionSchema>;

export const createGame = (hostName: string, now = Date.now()) => {
    const host: Player = {
        id: newId(),
        name: name.parse(hostName),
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
        map: null,
        questions: [],
        content: null,
        round: null,
        results: [],
    };
    return { game, player: host };
};

export const addPlayer = (game: Game, playerName: string) => {
    if (game.players.length >= 50) throw new GameError("Spel is vol");
    const player: Player = {
        id: newId(),
        name: name.parse(playerName),
        teamId: null,
    };
    return {
        game: touch({ ...game, players: [...game.players, player] }),
        player,
    };
};

const touch = (game: Game): Game => ({
    ...game,
    version: game.version + 1,
    updatedAt: Date.now(),
});

const requireHost = (game: Game, playerId: string) => {
    if (game.hostId !== playerId) {
        throw new GameError("Alleen de spelleider kan dit", 403);
    }
};
const requireTeam = (game: Game, teamId: string | null) => {
    if (teamId !== null && !game.teams.some((t) => t.id === teamId)) {
        throw new GameError("Team bestaat niet", 404);
    }
};
const requirePlayer = (game: Game, playerId: string) => {
    const player = game.players.find((p) => p.id === playerId);
    if (!player) throw new GameError("Speler bestaat niet", 404);
    return player;
};
const setTeam = (game: Game, playerId: string, teamId: string | null) => ({
    ...game,
    players: game.players.map((p) =>
        p.id === playerId ? { ...p, teamId } : p,
    ),
});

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
        throw new GameError(
            `Ongeldige actie: ${parsed.error.issues[0]?.message ?? "onbekend"}`,
        );
    }
    const action = parsed.data;
    const now = ctx.now ?? Date.now();
    const me = requirePlayer(game, playerId);
    const inLobby = game.status === "lobby";

    switch (action.type) {
        case "rename-self":
            return touch({
                ...game,
                players: game.players.map((p) =>
                    p.id === me.id ? { ...p, name: action.name } : p,
                ),
            });

        case "create-team": {
            if (game.teams.length >= 10) throw new GameError("Te veel teams");
            const team = { id: newId(), name: action.name };
            // Wie een team maakt en nog geen team heeft, gaat er meteen in.
            const withTeam = { ...game, teams: [...game.teams, team] };
            return touch(
                me.teamId === null && inLobby
                    ? setTeam(withTeam, me.id, team.id)
                    : withTeam,
            );
        }

        case "rename-team":
            requireTeam(game, action.teamId);
            if (me.teamId !== action.teamId) requireHost(game, me.id);
            return touch({
                ...game,
                teams: game.teams.map((t) =>
                    t.id === action.teamId ? { ...t, name: action.name } : t,
                ),
            });

        case "delete-team":
            requireHost(game, me.id);
            requireTeam(game, action.teamId);
            if (!inLobby) throw new GameError("Kan alleen in de lobby");
            return touch({
                ...game,
                teams: game.teams.filter((t) => t.id !== action.teamId),
                players: game.players.map((p) =>
                    p.teamId === action.teamId ? { ...p, teamId: null } : p,
                ),
                hiderTeamId:
                    game.hiderTeamId === action.teamId
                        ? null
                        : game.hiderTeamId,
            });

        case "join-team":
            requireTeam(game, action.teamId);
            if (!inLobby) {
                throw new GameError("Van team wisselen kan alleen in de lobby");
            }
            return touch(setTeam(game, me.id, action.teamId));

        case "move-player":
            requireHost(game, me.id);
            requirePlayer(game, action.playerId);
            requireTeam(game, action.teamId);
            if (!inLobby) throw new GameError("Kan alleen in de lobby");
            return touch(setTeam(game, action.playerId, action.teamId));

        case "remove-player":
            requireHost(game, me.id);
            requirePlayer(game, action.playerId);
            if (action.playerId === me.id) {
                throw new GameError("Je kunt jezelf niet verwijderen");
            }
            return touch({
                ...game,
                players: game.players.filter((p) => p.id !== action.playerId),
            });

        case "make-host":
            requireHost(game, me.id);
            requirePlayer(game, action.playerId);
            return touch({ ...game, hostId: action.playerId });

        case "set-hider-team":
            requireHost(game, me.id);
            requireTeam(game, action.teamId);
            if (!inLobby) throw new GameError("Kan alleen in de lobby");
            return touch({ ...game, hiderTeamId: action.teamId });

        case "start": {
            requireHost(game, me.id);
            if (!inLobby) throw new GameError("Het spel loopt al");
            const used = new Set(game.players.map((p) => p.teamId));
            if (game.players.some((p) => p.teamId === null)) {
                throw new GameError("Nog niet iedereen zit in een team");
            }
            if (game.teams.filter((t) => used.has(t.id)).length < 2) {
                throw new GameError(
                    "Er zijn minstens twee teams met spelers nodig",
                );
            }
            if (!game.hiderTeamId || !used.has(game.hiderTeamId)) {
                throw new GameError("Kies welk team zich verstopt");
            }
            if (!game.map) throw new GameError("Kies eerst het speelgebied");
            const content = ctx.content;
            if (!content?.ok) {
                throw new GameError(
                    "De kaarten of regels op de server ontbreken of bevatten fouten",
                );
            }
            const snapshot = { rules: content.rules, cards: content.cards };
            return touch({
                ...game,
                status: "playing",
                content: snapshot,
                questions: [],
                results: [],
                round: newRound(1, game.hiderTeamId, snapshot, now),
            });
        }

        case "back-to-lobby":
            requireHost(game, me.id);
            return touch({
                ...game,
                status: "lobby",
                round: null,
                questions: [],
            });

        case "set-map":
            requireHost(game, me.id);
            if (!inLobby) {
                throw new GameError(
                    "Het speelgebied kan alleen in de lobby veranderen",
                );
            }
            return touch({ ...game, map: action.map });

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
            const question = (game.questions as any[]).find(
                (q) => q?.key === action.key,
            );
            if (!question) throw new GameError("Vraag niet gevonden", 404);
            if (round.asked.some((q) => q.key === action.key)) {
                throw new GameError("Deze vraag is al gesteld");
            }
            const category = String(question.id);
            const categoryRules =
                content.rules.categories[
                    category as keyof typeof content.rules.categories
                ];
            if (!categoryRules) {
                throw new GameError(`Geen regels voor ${category}-vragen`);
            }
            const subject = questionSubject(question);
            if (
                content.rules.uniqueQuestions &&
                subject &&
                round.asked.some((q) => q.subject === subject)
            ) {
                throw new GameError(
                    "Deze vraag (zelfde soort en waarde) is deze ronde al gesteld",
                );
            }
            const asked = {
                key: action.key,
                category,
                subject,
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
                        ...round,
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

        case "answer-question": {
            const round = requireRound(game);
            requireHiderOf(game, me);
            if (round.pendingKey !== action.key) {
                throw new GameError("Deze vraag staat niet open");
            }
            if (round.offer) {
                throw new GameError(
                    "Kies eerst welke kaarten je houdt van de vorige vraag",
                );
            }
            const asked = round.asked.find((q) => q.key === action.key)!;
            const { field, value } = parseAnswer(asked.category, action.answer);
            const late = now > asked.deadline;
            const categoryRules =
                game.content!.rules.categories[
                    asked.category as keyof Rules["categories"]
                ]!;
            const drawn = round.deck.slice(0, categoryRules.draw);
            let next: Round = {
                ...round,
                pendingKey: null,
                asked: round.asked.map((q) =>
                    q.key === action.key ? { ...q, answeredAt: now, late } : q,
                ),
                deck: round.deck.slice(drawn.length),
                offer: drawn.length
                    ? {
                          cards: drawn,
                          keep: Math.min(categoryRules.keep, drawn.length),
                          questionKey: action.key,
                      }
                    : null,
            };
            next = log(next, {
                at: now,
                by: me.id,
                kind: "answer",
                questionKey: action.key,
                late,
            });
            if (drawn.length) {
                next = log(next, {
                    at: now,
                    by: me.id,
                    kind: "draw",
                    cards: drawn,
                });
            }
            return touch({
                ...game,
                questions: (game.questions as any[]).map((q) =>
                    q?.key === action.key
                        ? {
                              ...q,
                              data: {
                                  ...q.data,
                                  [field]: value,
                                  hidden: false,
                                  drag: false,
                              },
                          }
                        : q,
                ),
                round: next,
            });
        }

        case "keep-cards": {
            const round = requireRound(game);
            requireHiderOf(game, me);
            const offer = round.offer;
            if (!offer)
                throw new GameError("Er zijn geen kaarten om te kiezen");
            const keep = [...new Set(action.cards)];
            if (keep.length !== offer.keep) {
                throw new GameError(
                    `Kies precies ${offer.keep} kaart${offer.keep === 1 ? "" : "en"}`,
                );
            }
            if (keep.some((c) => !offer.cards.includes(c))) {
                throw new GameError(
                    "Die kaart zat niet bij de getrokken kaarten",
                );
            }
            const limit = handLimit(game.content!);
            const over = round.hand.length + keep.length - limit;
            if (over > 0) {
                throw new GameError(
                    `Je hand is vol (max ${limit}). Gooi eerst ${over} kaart${over === 1 ? "" : "en"} weg.`,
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

        case "claim-found": {
            const round = requireRound(game);
            if (isHider(game, me)) {
                throw new GameError("Alleen zoekers melden 'gevonden'", 403);
            }
            if (!isSeeking(round, now)) {
                throw new GameError("De verstoptijd is nog niet voorbij");
            }
            if (round.foundClaim) {
                throw new GameError("'Gevonden' is al gemeld");
            }
            return touch({
                ...game,
                round: log(
                    { ...round, foundClaim: { at: now, by: me.id } },
                    { at: now, by: me.id, kind: "found-claim" },
                ),
            });
        }

        case "confirm-found": {
            const round = requireRound(game);
            requireHiderOf(game, me);
            const claim = round.foundClaim;
            if (!claim) throw new GameError("Niemand heeft 'gevonden' gemeld");
            const result: RoundResult = {
                number: round.number,
                hiderTeamId: round.hiderTeamId,
                startedAt: round.startedAt,
                hidingEndsAt: round.hidingEndsAt,
                endedAt: claim.at,
                seekingMs: Math.max(0, claim.at - round.hidingEndsAt),
            };
            return touch({
                ...game,
                results: [...game.results, result],
                round: log(
                    { ...round, endedAt: claim.at, pendingKey: null },
                    { at: now, by: me.id, kind: "round-end" },
                ),
            });
        }

        case "reject-found": {
            const round = requireRound(game);
            requireHiderOf(game, me);
            if (!round.foundClaim) {
                throw new GameError("Niemand heeft 'gevonden' gemeld");
            }
            return touch({
                ...game,
                round: log(
                    { ...round, foundClaim: null },
                    { at: now, by: me.id, kind: "found-reject" },
                ),
            });
        }

        case "next-round": {
            requireHost(game, me.id);
            const round = game.round;
            if (game.status !== "playing" || !round) {
                throw new GameError("Het spel loopt niet");
            }
            if (round.endedAt === null) {
                throw new GameError("De huidige ronde is nog niet afgelopen");
            }
            const used = new Set(game.players.map((p) => p.teamId));
            const candidates = game.teams.filter((t) => used.has(t.id));
            let hiderTeamId = action.hiderTeamId;
            if (hiderTeamId) {
                if (!candidates.some((t) => t.id === hiderTeamId)) {
                    throw new GameError("Dat team kan zich niet verstoppen");
                }
            } else {
                // Standaard: het volgende team in de lijst.
                const i = candidates.findIndex(
                    (t) => t.id === round.hiderTeamId,
                );
                hiderTeamId = candidates[(i + 1) % candidates.length].id;
            }
            return touch({
                ...game,
                hiderTeamId,
                questions: [],
                round: newRound(
                    round.number + 1,
                    hiderTeamId,
                    game.content!,
                    now,
                ),
            });
        }
    }
};

const isHider = (game: Game, player: Player) =>
    !!game.round && player.teamId === game.round.hiderTeamId;

const requireRound = (game: Game) => {
    if (game.status !== "playing" || !game.round || !game.content) {
        throw new GameError("Het spel loopt niet");
    }
    if (game.round.endedAt !== null) {
        throw new GameError("Deze ronde is afgelopen");
    }
    return game.round;
};

const requireHiderOf = (game: Game, player: Player) => {
    if (!isHider(game, player)) {
        throw new GameError("Alleen het verstopteam kan dit", 403);
    }
};

/** Een kaart zoals de verstoppers hem zien. */
const cardView = (game: Game, instance: string) => {
    const card = game.content?.cards.find((c) => c.id === cardIdOf(instance));
    return card
        ? {
              instance,
              id: card.id,
              type: card.type,
              title: card.title,
              text: card.text,
              effect: card.effect,
              cost: card.cost ?? null,
          }
        : { instance, id: cardIdOf(instance), type: "unknown", title: "?" };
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
    return {
        ...rest,
        serverNow: now,
        role: !round ? null : hider ? "hider" : "seeker",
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
            asked: round.asked,
            deckCount: round.deck.length,
            discardCount: round.discard.length,
            handCount: round.hand.length,
            handLimit: content ? handLimit(content) : null,
            hand: hider ? round.hand.map((c) => cardView(game, c)) : null,
            offer: round.offer && {
                keep: round.offer.keep,
                count: round.offer.cards.length,
                questionKey: round.offer.questionKey,
                cards: hider
                    ? round.offer.cards.map((c) => cardView(game, c))
                    : null,
            },
            log: round.log.map(({ cards, ...entry }) => ({
                ...entry,
                count: cards?.length ?? null,
                cards:
                    hider && cards ? cards.map((c) => cardView(game, c)) : null,
            })),
        },
    };
};
