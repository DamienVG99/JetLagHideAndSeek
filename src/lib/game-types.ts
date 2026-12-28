// Types van de spelstand, zoals de spelserver ze stuurt.
import type { QuestionMenu } from "./question-menu";

export type GamePlayer = { id: string; name: string; teamId: string | null };
export type GameTeam = { id: string; name: string };
export type GameCard = {
    instance: string;
    id: string;
    type: "time-bonus" | "powerup" | "curse" | "unknown";
    title: string;
    text?: string;
    effect?: { kind: string; [key: string]: unknown };
    /** Vaste tijdbonus in minuten (voor deze spelgrootte). */
    bonusMinutes?: number;
    cost?: { discard: number } | null;
    /** Curse: wat het kost om te spelen, met de getallen voor deze spelgrootte. */
    castingCost?: CastingCost | null;
};
export type ProofKind = "none" | "photo" | "video" | "photo-or-video";
export type CastingCost =
    | {
          kind: "discard-cards";
          count: number;
          cardType?: "time-bonus" | "powerup" | "curse";
      }
    | { kind: "discard-hand"; except?: "time-bonus" | "powerup" | "curse" }
    | { kind: "discard-bonus-minutes"; minutes: number }
    | { kind: "discard-random"; count: number }
    | { kind: "reduce-hand"; by: number }
    | { kind: "questions-answered"; min: number }
    | { kind: "task"; proof: ProofKind }
    | { kind: "dice"; sides: number; noEffect: "even" | "odd" }
    | {
          kind: "seekers-condition";
          text?: string;
          minDistanceKm?: number;
          maxDistanceKm?: number;
      };
/** Casting cost van een gespeelde curse. */
export type CurseCost = {
    paidAt?: number;
    kind: "task" | "dice" | "seekers-condition" | "discard";
    pending: boolean;
    proof?: ProofKind;
    sides?: number;
    noEffectOn?: "even" | "odd";
    roll?: number;
    text?: string;
    minDistanceKm?: number;
    maxDistanceKm?: number;
    discarded?: number;
    file?: { id: string; type: string };
};
/** Hoe lang een curse zonder effect zichtbaar blijft. */
export const NO_EFFECT_SHOWN_MS = 5 * 60_000;

/** Heeft deze curse geen (blijvend) effect: geen duur of opdracht, of de dobbelsteen redde hem? */
export const curseWithoutEffect = (curse: GameCurse) =>
    !curse.cost?.pending &&
    (curse.cost?.kind === "dice" &&
    curse.completedAt !== null &&
    curse.cost.roll !== undefined
        ? (curse.cost.roll % 2 === 0) === (curse.cost.noEffectOn === "even")
        : curse.completedAt === null &&
          curse.endsAt === null &&
          !curse.requiresCompletion);

/** Wanneer de zoekers de curse te zien kregen (voor de 5 minuten zichtbaar). */
export const curseShownAt = (curse: GameCurse) =>
    curse.cost?.paidAt ?? curse.playedAt;
export type AskedQuestion = {
    key: number;
    category: string;
    subject: string | null;
    askedBy: string;
    askedAt: number;
    deadline: number;
    answeredAt: number | null;
    late: boolean;
    vetoed?: boolean;
    randomized?: boolean;
    /** Vervallen door een move: telt niet meer mee. */
    expired?: boolean;
    /** Foto-vraag: waar de foto van moet zijn. */
    text?: string;
    /** Foto-vraag "willekeurige plek": alleen voor het verstopteam (zoekers na de ronde). */
    spot?: {
        direction: number;
        steps: number;
        unit: "meters" | "feet";
        meters: number;
        facing: number;
    };
    /** Foto-vraag: het antwoord (op te halen met `fetchPhoto`). */
    photo?: { id: string; type: string };
    /** Alle bestanden van het antwoord (meer dan één foto of een video). */
    photos?: { id: string; type: string }[];
    /** Foto-vraag met meerdere bestanden: zoveel zijn er al geüpload. */
    photoGot?: number;
    /** Weer-vraag: waarover (temperature, wind, air-quality, rain-chance, humidity). */
    metric?: string;
    /** Endgame (Expert mode): de verstoppers konden de vraag niet beantwoorden. */
    cannotAnswer?: boolean;
    /** Weer-vraag: waarden op de plek van de zoekers en van de verstoppers. */
    seekerValues?: Record<string, number>;
    weatherGrid?: [number, number, number][];
    weatherAt?: [number, number];
    hiderValues?: Record<string, number>;
    /** Weer-vraag: het antwoord van de verstoppers. */
    weather?: "higher" | "lower";
};
export type GameCurse = {
    id: string;
    /** Expert mode. */
    chosenCategory?: string;
    /** Alleen voor het verstopteam. */
    secret?: string;
    secretTriggeredAt?: number | null;
    banAfterNoMinutes?: number;
    resolution?: {
        failBanMinutes?: number;
        failDraw?: number;
        failKeep?: number;
    };
    resolved?: boolean;
    onlyCategories?: string[];
    perStation?: { draw: number; keep: number };
    card: GameCard;
    playedBy: string;
    playedAt: number;
    endsAt: number | null;
    blocksQuestions: boolean;
    requiresCompletion: boolean;
    /** Blijft actief tot het einde van de ronde. */
    untilRoundEnd?: boolean;
    /** Elke gestelde vraag loot opnieuw; dit is de categorie die nu uitstaat. */
    randomCategory?: boolean;
    disabledCategory?: string;
    /** Bonus (minuten) voor de verstoppers bij een overtreding, en wanneer die gemeld is. */
    penaltyMinutes?: number;
    penaltyAt?: number | null;
    completionClaim: {
        at: number;
        by: string;
        file?: { id: string; type: string };
    } | null;
    /** Bewijs dat de zoekers moeten sturen bij het voltooien. */
    completionProof?: ProofKind;
    completedAt: number | null;
    cost: CurseCost | null;
};
/** Loopt deze curse nog? (zelfde regel als de server) */
export const curseActive = (curse: GameCurse, now: number) =>
    !curse.cost?.pending &&
    curse.completedAt === null &&
    (curse.endsAt !== null
        ? now < curse.endsAt
        : curse.requiresCompletion || !!curse.untilRoundEnd);
export type LogEntry = {
    at: number;
    by: string | null;
    kind:
        | "round-start"
        | "hiding-ended"
        | "ask"
        | "answer"
        | "draw"
        | "keep"
        | "discard"
        | "found-claim"
        | "found-reject"
        | "round-end"
        | "play"
        | "veto"
        | "randomize"
        | "move"
        | "time-trap"
        | "time-trap-triggered"
        | "time-trap-dispute"
        | "time-trap-reverted"
        | "time-trap-rejected"
        | "endgame"
        | "endgame-end"
        | "curse-done-claim"
        | "curse-done"
        | "curse-done-reject"
        | "curse-penalty"
        | "curse-paid"
        | "curse-no-effect";
    questionKey?: number;
    late?: boolean;
    count: number | null;
    cards: GameCard[] | null;
    /** Gespeelde kaart: voor iedereen zichtbaar. */
    played: GameCard | null;
};
export type GameTimeTrap = {
    id: string;
    lat: number;
    lng: number;
    name: string;
    placedAt: number;
    triggeredAt: number | null;
    /** Opbrengst in minuten; pas bekend als hij afgegaan is. */
    minutes: number | null;
    /** De zoekers vinden dat hij onterecht afging. */
    disputedAt?: number | null;
};
export type GameRound = {
    number: number;
    hiderTeamId: string;
    startedAt: number;
    hidingEndsAt: number;
    endedAt: number | null;
    foundClaim: { at: number; by: string } | null;
    pendingKey: number | null;
    /** Vaste verstopplek: alleen voor het verstopteam, zoekers zien hem na de ronde. */
    hiderStop?: { lat: number; lng: number; name: string } | null;
    /** Startplek van het verstopteam (alleen met "verstoppen volgens de dienstregeling"). */
    hiderStart?: { lat: number; lng: number } | null;
    asked: AskedQuestion[];
    /** Null voor zoekers: de handgrootte van de verstoppers is geheim. */
    deckCount: number | null;
    discardCount: number | null;
    handCount: number | null;
    handLimit: number | null;
    curses: GameCurse[];
    /** Vragen (onderwerpen) die de zoekers niet meer mogen stellen. */
    excludedSubjects?: string[];
    /** Aantal komende vragen waarvoor de verstopper geen kaarten trekt. */
    freeQuestions?: number;
    /** Gespeelde move-kaarten: de zoekers zien de oorspronkelijke halte. */
    moves?: {
        at: number;
        endsAt: number;
        from: { lat: number; lng: number; name: string } | null;
    }[];
    /**
     * Time traps: het verstopteam ziet alle, de zoekers alleen de afgegane
     * (halte en opbrengst).
     */
    timeTraps?: GameTimeTrap[];
    /** Moment waarop de endgame begon. */
    endgameAt?: number | null;
    /** Alleen voor het verstopteam. */
    hand: GameCard[] | null;
    offer: {
        keep: number;
        count: number;
        questionKey: number;
        cards: GameCard[] | null;
        /** Tijdbonussen houden zonder limiet (telt samen als één kaart). */
        unlimitedBonus?: boolean;
        /** Na het antwoord mag er gedobbeld worden. */
        gamble?: { threshold: number; sides: number; rolled?: number } | null;
    } | null;
    /** Tot dit tijdstip mogen de zoekers geen vragen stellen. */
    banUntil?: number | null;
    /** Het deck, alleen met een "kaart uit het deck"-curse in de hand. */
    searchableDeck?: GameCard[] | null;
    log: LogEntry[];
};
export type RoundResult = {
    number: number;
    hiderTeamId: string;
    startedAt: number;
    hidingEndsAt: number;
    endedAt: number;
    seekingMs: number;
    /** Tijd dat de verstoptijd stilstond door te late antwoorden. */
    pausedMs?: number;
    bonusMinutes: number;
    /** Worpen van willekeurige tijdbonussen (Expert mode). */
    bonusRolls?: { card: string; roll: number; minutes: number }[];
    finalHand: GameCard[];
    scoreMs: number;
    asked: AskedQuestion[];
    /** Gestelde vragen van die ronde (voor de tijdlijn op de kaart). */
    questions?: unknown[];
    hiderLocation?: { lat: number; lng: number } | null;
    log: LogEntry[];
};
export type VehicleMode = "off" | "live" | "simulated";

/** Een voertuig op de kaart (live of gesimuleerd). */
export type Vehicle = {
    id: string;
    lat: number;
    lon: number;
    bearing: number | null;
    /** 0 tram, 1 metro, 2 trein, 3 bus, 4 veer; null = onbekend (live). */
    kind: number | null;
    line: string | null;
    next: string | null;
    /** Eindhalte van de rit (alleen gesimuleerd; live na het openen van de route). */
    end?: string | null;
    /** Waarmee de route op te vragen is, of null. */
    trip?: string | null;
    atStop: boolean;
};

/** Route van één voertuig: haltes met tijden (minuten sinds middernacht) en de lijn op de kaart. */
export type VehicleTrip = {
    line: string | null;
    kind: number;
    stops: { name: string; arr: number; dep: number }[];
    path: [number, number][];
};

export type VehicleReply = {
    source: "off" | "live" | "simulated";
    vehicles: Vehicle[];
    error?: "live-unconfigured" | "live-failed" | "no-timetable";
};

export type GameMessage = {
    id: string;
    at: number;
    from: string;
    to: "all" | "team";
    teamId: string | null;
    text: string;
};
export type TeamPosition = {
    playerId: string;
    lat: number;
    lng: number;
    at: number;
    /** Positie van een zoeker (alleen het verstopteam krijgt die). */
    seeker?: boolean;
};
export type GameSize = "small" | "medium" | "large";
export type HidingZone = {
    radius: number;
    unit: "miles" | "kilometers" | "meters";
};
export type GameState = {
    code: string;
    version: number;
    status: "lobby" | "playing";
    hostId: string;
    players: GamePlayer[];
    teams: GameTeam[];
    hiderTeamId: string | null;
    size: GameSize | null;
    /** Speelgroep (code) voor de eindstand over meerdere spellen. */
    groupCode?: string | null;
    /** Uitbreidingen die uit staan in dit spel. */
    disabledExpansions?: string[];
    map: GameMap | null;
    questions: unknown[];
    serverNow: number;
    role: "hider" | "seeker" | null;
    rules: {
        hidingMinutes: number;
        /** Uit de spelinstellingen (of de standaard), vastgelegd bij de start. */
        hidingZone?: HidingZone;
        handLimit: number;
        uniqueQuestions: boolean;
        lateAnswer?: { pauseHiderTime: boolean; noCards: boolean };
        move?: { minutes: number | Record<string, number> };
        randomize?: { radii: { radius: number; unit: string }[] };
        categories: Record<
            string,
            {
                draw: number;
                keep: number;
                answerMinutes: number;
                /** Expert mode: kaarten bij het antwoord "nee". */
                noDraw?: number;
                noKeep?: number;
            }
        >;
        /** Expert mode (vastgelegd bij de start): vragen mogen niet opnieuw. */
        expert?: {
            noRepeat?: boolean;
            endgame?: { cannotAnswer?: boolean; leaveAfterMinutes?: number };
        };
        /** Vaste vragen in het vragenmenu (al gefilterd op de spelgrootte). */
        questionMenu?: QuestionMenu;
    } | null;
    round: GameRound | null;
    results: RoundResult[];
    options?: {
        shareLocations: boolean;
        chat: boolean;
        /** Randomize op een thermometer: startpunt blijft staan. */
        thermometerKeepStart?: boolean;
        stopFilters?: string[];
        /** Straal van het verstopgebied voor dit spel; null = standaard. */
        hidingZone?: HidingZone | null;
        /** Voertuigen op de kaart: niet, live (realtime-feed) of volgens de dienstregeling. */
        vehicles?: VehicleMode;
        /** Verstoppen alleen op haltes die je volgens de dienstregeling op tijd haalt. */
        hidingReach?: boolean;
    };
    messages?: GameMessage[];
};
export type GameMap = {
    location: unknown;
    additional: unknown;
    poly: unknown;
};
export type Session = { code: string; token: string; playerId: string };
