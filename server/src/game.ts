// Spelstand en de acties die spelers mogen doen. De server is de scheidsrechter:
// elke actie wordt hier gecontroleerd voordat de stand verandert.
import { randomBytes, randomInt } from "node:crypto";

import { z } from "zod";

import {
    type Content,
    GAME_SIZES,
    type GameSize,
    type Rules,
    hidingZoneSchema,
    rulesForSize,
    sizesOf,
} from "./content.ts";
import { GameError } from "./errors.ts";
import { both } from "./i18n.ts";
import { describeIssue } from "./issues.ts";
import {
    bonusMinutes,
    type GameContent,
    cardIdOf,
    curseActive,
    handLimit,
    isSeeking,
    log,
    mergeQuestions,
    newRound,
    parseAnswer,
    questionSubject,
    type AskedQuestion,
    type LogEntry,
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
    /** Speelgroep (code) waar dit spel bij hoort, voor de eindstand. */
    groupCode: string | null;
    /** Spelgrootte (als rules.json groottes kent). */
    size: GameSize | null;
    /** Uitbreidingen die uit staan (de rest doet mee). */
    disabledExpansions: string[];
    /** Speelgebied zoals de kaart-app het opslaat (regio's of polygoon). */
    map: unknown;
    /** Vragen zoals de kaart-app ze opslaat. */
    questions: unknown[];
    /** Kaarten en regels vanaf de start van het spel. */
    content: GameContent | null;
    round: Round | null;
    results: RoundResult[];
    options: GameOptions;
    messages: Message[];
};

/**
 * Soorten haltes die meetellen voor verstopgebieden (OSM-filters, dezelfde
 * als in de zijbalk van de kaart-app). Alleen deze mogen: ze komen in
 * Overpass-zoekopdrachten terecht.
 */
export const STOP_FILTERS = [
    "[railway=station]",
    "[railway=halt]",
    "[railway=stop]",
    "[railway=tram_stop]",
    "[highway=bus_stop]",
    "[amenity=ferry_terminal]",
    "[public_transport=platform][platform=ferry]",
    "[railway=funicular]",
    "[aerialway=station]",
    "[railway=station][subway!=yes]",
    "[railway=station][subway=yes]",
    "[railway=station][light_rail=yes]",
    "[railway=halt][light_rail=yes]",
] as const;

export type GameOptions = {
    /** Teamgenoten zien elkaars live positie. */
    shareLocations: boolean;
    /** Berichten tussen spelers. */
    chat: boolean;
    /** Welke haltes verstopgebieden zijn (en waar de verstopper vaststaat). */
    stopFilters: string[];
    /**
     * Straal van het verstopgebied, gekozen bij het aanmaken van het spel.
     * null = de standaard uit rules.json.
     */
    hidingZone: HidingZone | null;
};
export type HidingZone = z.infer<typeof hidingZoneSchema>;
/** Bovengrens zodat een tikfout (bijv. 500 mijl) het spel niet onspeelbaar maakt. */
const MAX_HIDING_ZONE_METERS = 50_000;
const UNIT_METERS = { meters: 1, kilometers: 1000, miles: 1609.344 } as const;
export const DEFAULT_OPTIONS: GameOptions = {
    shareLocations: false,
    chat: true,
    stopFilters: [
        "[railway=station]",
        "[railway=halt]",
        "[railway=tram_stop]",
        "[highway=bus_stop]",
    ],
    hidingZone: null,
};

export type Message = {
    id: string;
    at: number;
    from: string;
    /** "team": alleen het eigen team van de afzender. */
    to: "all" | "team";
    teamId: string | null;
    text: string;
};
const MAX_MESSAGES = 300;

const point = z.object({
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180),
});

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
    z.object({ type: z.literal("set-size"), size: z.enum(GAME_SIZES) }),
    z.object({
        type: z.literal("set-expansion"),
        expansion: z.string(),
        enabled: z.boolean(),
    }),
    z.object({ type: z.literal("end-hiding") }),
    z.object({ type: z.literal("back-to-lobby") }),
    z.object({ type: z.literal("set-map"), map: json }),
    z.object({
        type: z.literal("set-questions"),
        questions: z.array(z.unknown()).max(500).and(json),
    }),
    z.object({ type: z.literal("ask-question"), key: z.number() }),
    z.object({
        type: z.literal("ask-photo"),
        /** Waar de foto van moet zijn (vrije tekst). */
        text: z.string().trim().min(1).max(200),
    }),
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
    z.object({
        type: z.literal("confirm-found"),
        /** Waar de verstoppers zaten (voor de tijdlijn op de kaart). */
        location: point.optional(),
    }),
    z.object({
        type: z.literal("set-hider-stop"),
        lat: z.number().min(-90).max(90),
        lng: z.number().min(-180).max(180),
        name: z.string().trim().min(1).max(120),
    }),
    z.object({
        type: z.literal("set-hiding-zone"),
        /** null = terug naar de standaard uit rules.json. */
        zone: hidingZoneSchema.nullable(),
    }),
    z.object({
        type: z.literal("set-option"),
        option: z.enum(["shareLocations", "chat"]),
        value: z.boolean(),
    }),
    z.object({
        type: z.literal("set-stop-filters"),
        filters: z.array(z.enum(STOP_FILTERS)).min(1).max(STOP_FILTERS.length),
    }),
    z.object({
        type: z.literal("send-message"),
        text: z.string().trim().min(1).max(500),
        to: z.enum(["all", "team"]),
    }),
    z.object({ type: z.literal("reject-found") }),
    z.object({
        type: z.literal("next-round"),
        hiderTeamId: z.string().optional(),
    }),
    z.object({
        type: z.literal("play-card"),
        card: z.string(),
        /** Kaarten die als kosten of voor "weggooien en trekken" weggaan. */
        discard: z.array(z.string()).max(20).default([]),
        /** Doelkaart voor "dupliceren". */
        target: z.string().optional(),
        /** Nieuwe vraag bij "willekeurige vraag". */
        question: json.optional(),
    }),
    z.object({ type: z.literal("curse-done"), curseId: z.string() }),
    z.object({ type: z.literal("confirm-curse"), curseId: z.string() }),
    z.object({ type: z.literal("reject-curse"), curseId: z.string() }),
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

/** Mag deze speler nu een vraag stellen? (Gedeeld door gewone en foto-vragen.) */
const requireCanAsk = (game: Game, round: Round, me: Player, now: number) => {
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
    if (round.curses.some((c) => c.blocksQuestions && curseActive(c, now))) {
        throw new GameError("Er loopt een curse: vragen stellen kan nu niet");
    }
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
            const sizes = sizesOf(content.rules);
            if (sizes.length && (!game.size || !sizes.includes(game.size))) {
                throw new GameError("Kies eerst de spelgrootte");
            }
            // Alleen het basisspel en de uitbreidingen die aan staan.
            const cards = content.cards.filter(
                (card) =>
                    !card.expansion ||
                    !game.disabledExpansions.includes(card.expansion),
            );
            if (!cards.length) {
                throw new GameError("Er zitten geen kaarten in het deck");
            }
            const rules = rulesForSize(
                content.rules,
                sizes.length ? game.size : null,
            );
            const hidingZone = game.options.hidingZone ?? rules.hidingZone;
            const snapshot = {
                // De straal komt uit de spelinstellingen, niet uit de grootte.
                rules: hidingZone ? { ...rules, hidingZone } : rules,
                cards,
            };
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

        case "set-expansion": {
            requireHost(game, me.id);
            if (!inLobby) throw new GameError("Kan alleen in de lobby");
            const others = game.disabledExpansions.filter(
                (id) => id !== action.expansion,
            );
            return touch({
                ...game,
                disabledExpansions: action.enabled
                    ? others
                    : [...others, action.expansion],
            });
        }

        case "set-option":
            requireHost(game, me.id);
            return touch({
                ...game,
                options: { ...game.options, [action.option]: action.value },
            });

        case "set-stop-filters":
            requireHost(game, me.id);
            if (!inLobby) throw new GameError("Kan alleen in de lobby");
            return touch({
                ...game,
                options: {
                    ...game.options,
                    stopFilters: [...new Set(action.filters)],
                },
            });

        case "set-hiding-zone": {
            requireHost(game, me.id);
            if (!inLobby) throw new GameError("Kan alleen in de lobby");
            const zone = action.zone;
            if (
                zone &&
                zone.radius * UNIT_METERS[zone.unit] > MAX_HIDING_ZONE_METERS
            ) {
                throw new GameError("Die straal is te groot");
            }
            return touch({
                ...game,
                options: { ...game.options, hidingZone: zone },
            });
        }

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

        case "set-size":
            requireHost(game, me.id);
            if (!inLobby) throw new GameError("Kan alleen in de lobby");
            return touch({ ...game, size: action.size });

        case "end-hiding": {
            // Klaar met verstoppen: het zoeken begint meteen.
            const round = requireRound(game);
            if (!isHider(game, me) && game.hostId !== me.id) {
                throw new GameError(
                    "Alleen het verstopteam of de spelleider kan dit",
                    403,
                );
            }
            if (now >= round.hidingEndsAt) {
                throw new GameError("De verstoptijd is al voorbij");
            }
            return touch({
                ...game,
                round: log(
                    { ...round, hidingEndsAt: now },
                    { at: now, by: me.id, kind: "hiding-ended" },
                ),
            });
        }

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

        case "ask-photo": {
            const round = requireRound(game);
            requireCanAsk(game, round, me, now);
            const categoryRules = game.content!.rules.categories.photo;
            if (!categoryRules) {
                throw new GameError("Foto-vragen staan niet in de regels");
            }
            // Foto-vragen staan niet in de kaart-app; ze krijgen een eigen
            // (negatieve) sleutel, zodat ze nooit botsen met kaartvragen.
            const key = -(
                round.asked.filter((q) => q.category === "photo").length + 1
            );
            const asked: AskedQuestion = {
                key,
                category: "photo",
                subject: null,
                text: action.text,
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
                        ...round,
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
            const { field, value } = parseAnswer(asked.category, action.answer);
            return finishAnswer(game, me, asked, now, (q) => ({
                ...q,
                data: { ...q.data, [field]: value, hidden: false, drag: false },
            }));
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
            const seekingMs = Math.max(0, claim.at - round.hidingEndsAt);
            const bonus = bonusMinutes(game.content!, round.hand);
            const ended = log(
                { ...round, endedAt: claim.at, pendingKey: null },
                { at: now, by: me.id, kind: "round-end" },
            );
            const result: RoundResult = {
                number: round.number,
                hiderTeamId: round.hiderTeamId,
                startedAt: round.startedAt,
                hidingEndsAt: round.hidingEndsAt,
                endedAt: claim.at,
                seekingMs,
                bonusMinutes: bonus,
                finalHand: round.hand,
                scoreMs: seekingMs + bonus * 60_000,
                asked: round.asked,
                // Gestelde vragen bewaren: bij de volgende ronde gaan ze weg.
                questions: (game.questions as any[]).filter((q) =>
                    round.asked.some((a) => a.key === q?.key),
                ),
                // De vaste plek gaat voor op wat de telefoon meestuurt.
                hiderLocation: round.hiderStop
                    ? { lat: round.hiderStop.lat, lng: round.hiderStop.lng }
                    : (action.location ?? null),
                log: ended.log,
            };
            return touch({
                ...game,
                results: [...game.results, result],
                round: ended,
            });
        }

        case "set-hider-stop": {
            const round = requireRound(game);
            requireHiderOf(game, me);
            if (now < round.hidingEndsAt) {
                throw new GameError("De verstoptijd is nog niet voorbij");
            }
            // Eerste telefoon wint; na een move-kaart is de plek weer vrij.
            if (round.hiderStop) {
                throw new GameError("De verstopplek staat al vast");
            }
            return touch({
                ...game,
                round: {
                    ...round,
                    hiderStop: {
                        lat: action.lat,
                        lng: action.lng,
                        name: action.name,
                    },
                },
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

        case "play-card":
            return touch({
                ...game,
                ...playCard(game, me, action, now),
            });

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

const requireCurse = (round: Round, curseId: string) => {
    const curse = round.curses.find((c) => c.id === curseId);
    if (!curse) throw new GameError("Curse niet gevonden", 404);
    return curse;
};

const updateCurse = (
    round: Round,
    curseId: string,
    changes: Partial<Round["curses"][number]>,
): Round => ({
    ...round,
    curses: round.curses.map((c) =>
        c.id === curseId ? { ...c, ...changes } : c,
    ),
});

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

const requireOpenQuestion = (round: Round, key: number) => {
    if (round.pendingKey !== key) {
        throw new GameError("Deze vraag staat niet open");
    }
    if (round.offer) {
        throw new GameError(
            "Kies eerst welke kaarten je houdt van de vorige vraag",
        );
    }
    return round.asked.find((q) => q.key === key)!;
};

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
): Game => {
    const round = game.round!;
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
            q.key === asked.key
                ? { ...q, answeredAt: now, late, ...(photo ? { photo } : {}) }
                : q,
        ),
        deck: round.deck.slice(drawn.length),
        offer: drawn.length
            ? {
                  cards: drawn,
                  keep: Math.min(categoryRules.keep, drawn.length),
                  questionKey: asked.key,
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
    return finishAnswer(game, me, asked, now, null, photo);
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

/** Logregel voor een speler: gespeelde kaarten ziet iedereen, de rest alleen de verstoppers. */
const logView = (
    game: Game,
    { cards, played, ...entry }: LogEntry,
    showCards: boolean,
) => ({
    ...entry,
    count: cards?.length ?? null,
    cards: showCards && cards ? cards.map((c) => cardView(game, c)) : null,
    played: played ? cardView(game, played) : null,
});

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
            asked: round.asked,
            deckCount: round.deck.length,
            discardCount: round.discard.length,
            handCount: round.hand.length,
            handLimit: content ? handLimit(content, round) : null,
            curses: round.curses.map((curse) => ({
                ...curse,
                card: cardView(game, curse.card),
            })),
            // Verborgen voor zoekers tot de ronde voorbij is.
            hiderStop: hider || round.endedAt !== null ? round.hiderStop : null,
            hand: hider ? round.hand.map((c) => cardView(game, c)) : null,
            offer: round.offer && {
                keep: round.offer.keep,
                count: round.offer.cards.length,
                questionKey: round.offer.questionKey,
                cards: hider
                    ? round.offer.cards.map((c) => cardView(game, c))
                    : null,
            },
            log: round.log.map((entry) => logView(game, entry, hider)),
        },
        // Na een ronde is alles openbaar: hand en hele tijdlijn.
        results: game.results.map((result) => ({
            ...result,
            finalHand: result.finalHand.map((c) => cardView(game, c)),
            log: result.log.map((entry) => logView(game, entry, true)),
        })),
    };
};
