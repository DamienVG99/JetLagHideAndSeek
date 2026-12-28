// Rondes: verstoptijd, zoeken, één vraag tegelijk met antwoordtijd, en het
// deck en de hand van de verstoppers. Alle getallen komen uit rules.json op
// de server; hier staan alleen de spelregels als mechaniek.
import { randomInt } from "node:crypto";

import { z } from "zod";

import { DEFAULT_LATE_ANSWER, valueForSize } from "./content.ts";
import type { Card, Effect, GameSize, Proof, Rules } from "./content.ts";
import { GameError } from "./errors.ts";

/** Kaarten en regels zoals ze golden bij de start van het spel. */
export type GameContent = {
    rules: Rules;
    cards: Card[];
    /** Expert mode (een uitbreiding met `expert: true` stond aan bij de start). */
    expert?: boolean;
};

export type AskedQuestion = {
    key: number;
    category: string;
    /** Soort + waarde, voor "deze vraag is al gesteld". */
    subject: string | null;
    askedBy: string;
    askedAt: number;
    deadline: number;
    answeredAt: number | null;
    late: boolean;
    /** Geweigerd met een kaart: er komt geen antwoord. */
    vetoed?: boolean;
    /** Vervangen door een willekeurige vraag uit dezelfde categorie. */
    randomized?: boolean;
    /** Vervallen door een move: telt niet meer mee, blijft alleen in het logboek. */
    expired?: boolean;
    /** Foto-vraag: waar de foto van moet zijn. */
    text?: string;
    /** Weer-vraag: waarover (temperatuur, wind, ...). */
    metric?: string;
    /** Weer-vraag: waarden op de plek van de zoekers en van de verstoppers (alle soorten). */
    seekerValues?: Record<string, number>;
    /** Momentopname van het weer over het speelgebied: [lat, lng, waarde]. */
    weatherGrid?: [number, number, number][];
    /** Plek van de zoekers bij het vragen: [lat, lng]. */
    weatherAt?: [number, number];
    hiderValues?: Record<string, number>;
    /** Weer-vraag: is de waarde van de verstoppers hoger of lager dan die van de zoekers? */
    weather?: "higher" | "lower";
    /** Telt niet mee voor "niet opnieuw" (een misser tijdens een radar-curse). */
    uncounted?: boolean;
    /** Endgame (Expert mode): de verstoppers konden de vraag niet beantwoorden. */
    cannotAnswer?: boolean;
    /** Het antwoord was "nee" (Matching, Radar, Thermometer): bepaalt de beloning. */
    no?: boolean;
    /**
     * Foto-vraag "willekeurige plek": geloot door de server, alleen zichtbaar
     * voor de verstoppers. Richting 1-8 (1 = N, 2 = NE, ... 8 = NW) vanaf de
     * halte van het verstopgebied, de afstand in stappen van 100 `unit`
     * (`meters` is die afstand omgerekend) en de kijkrichting 1-8.
     */
    spot?: {
        direction: number;
        steps: number;
        unit: "meters" | "feet";
        meters: number;
        facing: number;
    };
    /** Foto-vraag: de geüploade foto (bestand staat in `photos/<code>/`). */
    photo?: { id: string; type: string };
    /** Alle bestanden van het antwoord (bij meer dan één foto of een video). */
    photos?: { id: string; type: string }[];
    /** Al geüploade delen van een antwoord met meerdere bestanden (nog niet af). */
    photoParts?: { id: string; type: string }[];
};

/** Hoe de casting cost van een curse ervoor staat (vastgelegd bij het spelen). */
export type CurseCost = {
    /** Wanneer de casting cost betaald is (opdracht of dobbelsteen). */
    paidAt?: number;
    kind: "task" | "dice" | "seekers-condition" | "discard";
    /** Opdracht of dobbelsteen: de verstoppers moeten nog bewijs sturen. */
    pending: boolean;
    /** Welk bewijs de opdracht vraagt. */
    proof?: Proof;
    /** Dobbelsteen: aantal zijden en bij welke uitkomst de curse geen effect heeft. */
    sides?: number;
    noEffectOn?: "even" | "odd";
    roll?: number;
    /** Voorwaarde voor de zoekers (bevestigd door de verstoppers). */
    text?: string;
    minDistanceKm?: number;
    maxDistanceKm?: number;
    /** Aantal weggegooide kaarten (welke zien alleen de verstoppers in het logboek). */
    discarded?: number;
    /** Bewijs (bestand staat in `photos/<code>/`). */
    file?: { id: string; type: string };
    /** Duur in minuten die pas ingaat als de kosten betaald zijn. */
    durationMinutes?: number;
};

/** Een gespeelde move-kaart: de verstoppers verhuizen terwijl de zoekers wachten. */
export type MoveRecord = {
    at: number;
    /** Einde van de move-klok; tot dan stilstaan en geen vragen. */
    endsAt: number;
    /** De halte waar de verstoppers vandaan gingen; de zoekers krijgen die te zien. */
    from: HiderStop | null;
    /** De vragen die door deze move vervielen (voor de tijdlijn na de ronde). */
    questions?: unknown[];
};

/** Een time trap die de verstoppers op een halte hebben gelegd. */
export type TimeTrap = {
    id: string;
    /** Gespeelde kaart-instantie. */
    card: string;
    lat: number;
    lng: number;
    name: string;
    placedAt: number;
    /** Wanneer een zoeker langskwam; daarna is de val af. */
    triggeredAt: number | null;
    /** Opbrengst in minuten, vastgelegd bij het afgaan. */
    minutes: number | null;
    /** De zoekers vinden dat hij onterecht afging; de verstoppers kunnen hem terugdraaien. */
    disputedAt?: number | null;
    /** Na een terugdraaiing gaat hij tot dan niet opnieuw af. */
    pausedUntil?: number | null;
};

/** Een beloningswijziging van een curse, met de gekozen categorie al ingevuld. */
export type RewardMod = {
    categories?: string[];
    excludeCategories?: string[];
    extraDraw?: number;
    extraKeep?: number;
    unlimitedBonusKeep?: boolean;
    gamble?: { threshold: number; sides: number };
    freeCategories?: string[];
};

export type Curse = {
    id: string;
    /** Expert mode: door de verstoppers gekozen categorie en geheime vraag. */
    chosenCategory?: string;
    secret?: string;
    secretMinutes?: number;
    secretTriggeredAt?: number | null;
    /** Vragenstop na elk "nee" (minuten). */
    banAfterNoMinutes?: number;
    /** Voorwaardelijke curse: wat er bij mislukken gebeurt; `resolved` na de melding. */
    resolution?: {
        failBanMinutes?: number;
        failDraw?: number;
        failKeep?: number;
    };
    resolved?: boolean;
    /** Tot een radar-hit mogen alleen deze categorieën gesteld worden. */
    onlyCategories?: string[];
    repeatReward?: { draw: number; keep: number };
    mods?: RewardMod[];
    /** Trekken en houden per halte. */
    perStation?: { draw: number; keep: number };
    /** Gespeelde kaart-instantie. */
    card: string;
    playedBy: string;
    playedAt: number;
    /** Einde van de looptijd, of null zonder looptijd. */
    endsAt: number | null;
    blocksQuestions: boolean;
    requiresCompletion: boolean;
    /** Blijft actief tot het einde van de ronde. */
    untilRoundEnd?: boolean;
    /** Elke gestelde vraag loot opnieuw een categorie die uitstaat. */
    randomCategory?: boolean;
    /** De categorie die nu uitstaat (alleen bij `randomCategory`). */
    disabledCategory?: string;
    /** Bonus voor de verstoppers bij een overtreding (minuten) en wanneer die gemeld is. */
    penaltyMinutes?: number;
    penaltyAt?: number | null;
    /** Zoekers melden dat de opdracht klaar is; verstoppers bevestigen. */
    completionClaim: {
        at: number;
        by: string;
        /** Bewijs van de zoekers (bestand staat in `photos/<code>/`). */
        file?: { id: string; type: string };
    } | null;
    /** Welk bewijs de zoekers moeten sturen bij het voltooien. */
    completionProof: Proof;
    completedAt: number | null;
    /** Casting cost; null = geen. */
    cost: CurseCost | null;
};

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
    /** Kaart-instanties (alleen zichtbaar voor de verstoppers). */
    cards?: string[];
    /** Gespeelde kaart: voor iedereen zichtbaar. */
    played?: string;
    late?: boolean;
};

export type Round = {
    number: number;
    hiderTeamId: string;
    startedAt: number;
    hidingEndsAt: number;
    endedAt: number | null;
    foundClaim: { at: number; by: string } | null;
    pendingKey: number | null;
    asked: AskedQuestion[];
    /** Kaart-instanties, bijv. "kaart-id#2". Bovenaan = index 0. */
    deck: string[];
    discard: string[];
    hand: string[];
    /** Getrokken kaarten waaruit de verstoppers nog moeten kiezen. */
    offer: {
        cards: string[];
        keep: number;
        questionKey: number;
        /** Tijdbonussen houden zonder limiet (telt samen als één kaart). */
        unlimitedBonus?: boolean;
        /** Na het antwoord mag er gedobbeld worden (curse). */
        gamble?: { threshold: number; sides: number; rolled?: number };
    } | null;
    /** Tot dit tijdstip mogen de zoekers geen vragen stellen (curse). */
    banUntil: number | null;
    /** Extra handruimte door gespeelde kaarten. */
    handLimitBonus: number;
    /** Bonusminuten door overtredingen van curses (gemeld door de verstoppers). */
    penaltyMinutes: number;
    /** Aantal komende vragen dat gratis is (geen kaarten voor de verstopper). */
    freeQuestions: number;
    /** Extra getrokken kaarten bij de komende vragen. */
    extraDraw: { left: number; draw: number } | null;
    /** Vragen (onderwerpen) die de zoekers niet meer mogen stellen. */
    excludedSubjects: string[];
    curses: Curse[];
    /** Gespeelde move-kaarten, oudste eerst. */
    moves: MoveRecord[];
    /** Time traps die de verstoppers hebben gelegd (ook afgegane). */
    timeTraps: TimeTrap[];
    /** Sinds wanneer een zoeker binnen het verstopgebied is (endgame); null = geen endgame. */
    endgameAt: number | null;
    /** Expert mode: sinds wanneer alle zoekers buiten het verstopgebied zijn (de endgame loopt dan nog door). */
    endgameOutsideAt: number | null;
    /** Vaste verstopplek (halte) van het verstopteam; null tot vastgezet of na een move-kaart. */
    hiderStop: HiderStop | null;
    /** Waar het verstopteam begon (alleen bij "verstoppen volgens de dienstregeling"). */
    hiderStart: { lat: number; lng: number } | null;
    log: LogEntry[];
};

export type HiderStop = { lat: number; lng: number; name: string };

export type RoundResult = {
    number: number;
    hiderTeamId: string;
    startedAt: number;
    hidingEndsAt: number;
    endedAt: number;
    /** Tijd vanaf het einde van de verstoptijd tot gevonden, zonder de pauzes door te late antwoorden. */
    seekingMs: number;
    /** Tijd dat de verstoptijd stilstond door te late antwoorden. */
    pausedMs: number;
    /** Tijdbonussen die bij het einde in de hand zaten. */
    bonusMinutes: number;
    /** Worpen van willekeurige tijdbonussen (kaart-instantie, oogsom en minuten). */
    bonusRolls?: { card: string; roll: number; minutes: number }[];
    /** Kaarten in de hand bij het einde (na de ronde zichtbaar voor iedereen). */
    finalHand: string[];
    /** Score = zoektijd + tijdbonussen. */
    scoreMs: number;
    asked: AskedQuestion[];
    /** De gestelde vragen zoals de kaart-app ze opslaat. */
    questions: unknown[];
    /** Waar de verstoppers zaten, als hun telefoon dat meestuurde. */
    hiderLocation: { lat: number; lng: number } | null;
    log: LogEntry[];
};

const MINUTE = 60_000;

export const cardIdOf = (instance: string) => instance.split("#")[0];

const shuffle = <T>(items: T[]) => {
    const out = [...items];
    for (let i = out.length - 1; i > 0; i--) {
        const j = randomInt(i + 1);
        [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
};

export const buildDeck = (cards: Card[]) =>
    shuffle(
        cards.flatMap((card) =>
            Array.from({ length: card.count }, (_, i) => `${card.id}#${i + 1}`),
        ),
    );

/**
 * Haalt per effect uit `startingEffects` (Expert mode) één kaart uit het
 * deck, bijv. een veto-kaart: de verstoppers beginnen er elke ronde mee.
 */
const dealStartingCards = (deck: string[], content: GameContent) => {
    const hand: string[] = [];
    for (const kind of content.expert
        ? (content.rules.expert?.startingEffects ?? [])
        : []) {
        const found = deck.find(
            (instance) =>
                content.cards.find((c) => c.id === cardIdOf(instance))?.effect
                    .kind === kind,
        );
        if (found) hand.push(found);
    }
    return { hand, deck: deck.filter((c) => !hand.includes(c)) };
};

export const newRound = (
    number: number,
    hiderTeamId: string,
    content: GameContent,
    now: number,
): Round => {
    const dealt = dealStartingCards(buildDeck(content.cards), content);
    return {
        number,
        hiderTeamId,
        startedAt: now,
        hidingEndsAt: now + content.rules.hidingMinutes * MINUTE,
        endedAt: null,
        foundClaim: null,
        pendingKey: null,
        asked: [],
        deck: dealt.deck,
        discard: [],
        hand: dealt.hand,
        offer: null,
        handLimitBonus: 0,
        banUntil: null,
        penaltyMinutes: 0,
        freeQuestions: 0,
        extraDraw: null,
        excludedSubjects: [],
        curses: [],
        moves: [],
        timeTraps: [],
        endgameAt: null,
        endgameOutsideAt: null,
        hiderStop: null,
        hiderStart: null,
        log: [{ at: now, by: null, kind: "round-start" }],
    };
};

export const isSeeking = (round: Round, now: number) =>
    round.endedAt === null && now >= round.hidingEndsAt;

/** Soort + waarde van een vraag uit de kaart-app, of null als die niet telt. */
export const questionSubject = (question: any): string | null => {
    const d = question?.data ?? {};
    switch (question?.id) {
        case "matching":
        case "measuring":
            // Zone- en grensvragen per bestuurlijk niveau zijn aparte vragen.
            return d.cat?.adminLevel !== undefined
                ? `${question.id}:${d.type}:${d.cat.adminLevel}`
                : `${question.id}:${d.type}`;
        case "radius":
            return `radius:${d.radius}${d.unit}`;
        case "weather":
            return `weather:${d.metric}`;
        case "tentacles":
            return `tentacles:${d.locationType}:${d.radius}${d.unit}`;
        default:
            return null;
    }
};

/** Velden die het antwoord vormen, per soort vraag. */
const ANSWER_FIELD: Record<string, string> = {
    radius: "within",
    thermometer: "warmer",
    matching: "same",
    measuring: "hiderCloser",
    tentacles: "location",
};

const tentacleAnswer = z.union([
    z.literal(false),
    z.object({
        type: z.literal("Feature"),
        geometry: z.object({
            type: z.literal("Point"),
            coordinates: z.array(z.number()).length(2),
        }),
        id: z.union([z.string(), z.number()]).optional(),
        properties: z.object({ name: z.any() }).passthrough(),
    }),
]);

/** Is dit het antwoord "nee" (Radar: buiten, Thermometer: kouder, Matching: niet gelijk)? */
export const isNoAnswer = (category: string, value: unknown) =>
    (category === "radius" ||
        category === "thermometer" ||
        category === "matching") &&
    value === false;

export const parseAnswer = (category: string, answer: unknown) => {
    const schema = category === "tentacles" ? tentacleAnswer : z.boolean();
    const parsed = schema.safeParse(answer);
    if (!parsed.success) throw new GameError("Ongeldig antwoord");
    return { field: ANSWER_FIELD[category], value: parsed.data };
};

/** UI-velden die spelers ook na het stellen van een vraag mogen aanpassen. */
const UI_FIELDS = ["collapsed", "hidden", "color", "colorA", "colorB"];

/**
 * Nieuwe vragenlijst van een zoeker. Gestelde vragen liggen vast: daarvan
 * wordt de versie van de server gehouden (op UI-velden na), en ze kunnen niet
 * verwijderd worden.
 */
export const mergeQuestions = (
    stored: any[],
    incoming: any[],
    round: Round,
) => {
    // Vervallen vragen (na een move) komen niet terug, ook niet van een
    // telefoon die nog de oude lijst heeft.
    const expired = new Set(
        round.asked.filter((q) => q.expired).map((q) => q.key),
    );
    incoming = incoming.filter((q) => !expired.has(q?.key));
    const asked = new Set(
        round.asked.filter((q) => !q.expired).map((q) => q.key),
    );
    const storedByKey = new Map(stored.map((q) => [q?.key, q]));
    const seen = new Set<number>();
    const result = incoming.map((q) => {
        if (!asked.has(q?.key)) return q;
        seen.add(q.key);
        const fixed = storedByKey.get(q.key);
        if (!fixed) return q;
        const ui = Object.fromEntries(
            UI_FIELDS.filter((f) => q.data && f in q.data).map((f) => [
                f,
                q.data[f],
            ]),
        );
        return { ...fixed, data: { ...fixed.data, ...ui, drag: false } };
    });
    for (const key of asked) {
        if (!seen.has(key) && storedByKey.has(key)) {
            result.push(storedByKey.get(key));
        }
    }
    return result;
};

/** Handlimiet nu (later kunnen kaarten die verhogen). */
export const handLimit = (content: GameContent, round?: Round) =>
    content.rules.handLimit + (round?.handLimitBonus ?? 0);

/**
 * Heeft deze curse een casting cost met een tussenstap (opdracht of
 * dobbelsteen)? Zoekers zien zo'n curse pas als de kosten betaald zijn.
 */
export const curseHasSteps = (curse: Curse | undefined) =>
    curse?.cost?.kind === "task" ||
    curse?.cost?.kind === "dice" ||
    // Een geheime-vraagcurse is pas zichtbaar als de zoekers de vraag stelden.
    (!!curse?.secret && !curse.secretTriggeredAt);

/** Loopt deze curse nog? */
export const curseActive = (curse: Curse, now: number) =>
    !curse.cost?.pending &&
    curse.completedAt === null &&
    (curse.endsAt !== null
        ? now < curse.endsAt
        : curse.requiresCompletion || !!curse.untilRoundEnd);

/** Loot een categorie die uitgezet wordt (alleen categorieën met regels in dit spel). */
export const rollDisabledCategory = (rules: Rules) => {
    const names = Object.keys(rules.categories);
    return names[randomInt(names.length)];
};

/**
 * Mag deze vraag gesteld worden? Niet als een lopende curse de categorie
 * uitzet, en niet als de verstoppers de vraag hebben uitgesloten.
 */
export const requireQuestionAllowed = (
    round: Round,
    category: string,
    subject: string | null,
    now: number,
    content?: GameContent,
) => {
    if (
        subject &&
        content?.expert &&
        content.rules.expert?.noRepeat !== false &&
        !restrictingCurse(round, now) &&
        repeatBlocked(round, category, subject, content.rules)
    ) {
        throw new GameError("Deze vraag is al gesteld en mag niet opnieuw");
    }
    if (
        round.curses.some(
            (c) => c.disabledCategory === category && curseActive(c, now),
        )
    ) {
        throw new GameError("Deze vraagcategorie staat uit door een curse");
    }
    const only = restrictingCurse(round, now);
    if (only && !only.onlyCategories!.includes(category)) {
        throw new GameError("Door een curse mag nu alleen een bepaalde vraag");
    }
    if (subject && round.excludedSubjects.includes(subject)) {
        throw new GameError("Deze vraag mag niet meer gesteld worden (curse)");
    }
};

/** Lopende curse die alleen bepaalde categorieën toestaat (tot een radar-hit). */
export const restrictingCurse = (round: Round, now: number) =>
    round.curses.find((c) => c.onlyCategories && curseActive(c, now));

/** Beloningswijzigingen van lopende curses, met de curse erbij. */
export const activeMods = (round: Round, now: number): RewardMod[] =>
    round.curses
        .filter((c) => curseActive(c, now))
        .flatMap((c) => c.mods ?? []);

/** Geldt een wijziging voor een vraag in deze categorie? */
export const modApplies = (mod: RewardMod, category: string) =>
    (!mod.categories?.length || mod.categories.includes(category)) &&
    !mod.excludeCategories?.includes(category);

/**
 * Expert mode: een vraag mag niet opnieuw, tot alle vragen van de categorie
 * uit het menu gesteld zijn; dan begint de categorie weer van voren af aan.
 * Geweigerde (veto) en vervallen vragen tellen niet mee.
 */
export const repeatBlocked = (
    round: Round,
    category: string,
    subject: string,
    rules: Rules,
) => {
    const menu = rules.questionMenu?.[category as "radius"] as
        | { free?: boolean }[]
        | undefined;
    const total = menu?.filter((q) => !q.free).length ?? 0;
    let used = new Set<string>();
    for (const q of round.asked) {
        if (
            q.category !== category ||
            !q.subject ||
            q.vetoed ||
            q.expired ||
            q.uncounted
        ) {
            continue;
        }
        used.add(q.subject);
        if (total > 0 && used.size >= total) used = new Set();
    }
    return used.has(subject);
};

/** Na een gestelde vraag loten curses met een willekeurige categorie opnieuw. */
export const rerollCategories = (
    round: Round,
    rules: Rules,
    now: number,
    subject: string | null = null,
) => ({
    ...round,
    curses: round.curses.map((c) => {
        // Geheime vraag gesteld: de curse gaat nu in.
        if (
            c.secret &&
            !c.secretTriggeredAt &&
            subject === c.secret &&
            curseActive(c, now)
        ) {
            return {
                ...c,
                secretTriggeredAt: now,
                untilRoundEnd: false,
                endsAt: now + (c.secretMinutes ?? 0) * 60_000,
            };
        }
        return c.randomCategory && curseActive(c, now)
            ? { ...c, disabledCategory: rollDisabledCategory(rules) }
            : c;
    }),
});

/** Regels voor te late antwoorden; oudere spellen hebben ze nog niet. */
export const lateRules = (rules: Rules) => ({
    ...DEFAULT_LATE_ANSWER,
    ...rules.lateAnswer,
});

/** Loopt er nu een move-klok? (Zoekers wachten; de verstoptijd staat stil.) */
export const moveActive = (round: Round, now: number) =>
    round.moves.some((m) => now >= m.at && now < m.endsAt);

/**
 * Tijd die de verstoptijd stilstond: bij een te laat antwoord van de deadline
 * tot het antwoord (of tot `until`), en tijdens een move-klok.
 */
export const pausedMs = (round: Round, rules: Rules, until: number) => {
    const late = lateRules(rules).pauseHiderTime
        ? round.asked.reduce((sum, q) => {
              const from = Math.max(q.deadline, round.hidingEndsAt);
              const to = Math.min(q.answeredAt ?? until, until);
              return sum + Math.max(0, to - from);
          }, 0)
        : 0;
    const moving = round.moves.reduce(
        (sum, m) => sum + Math.max(0, Math.min(m.endsAt, until) - m.at),
        0,
    );
    return late + moving;
};

/**
 * Tijdbonus van de kaarten in een hand, in minuten. Een kopie-kaart
 * (`duplicate`) die aan het eind nog in de hand zit, telt als kopie van de
 * hoogste tijdbonus in die hand (alleen als hij geen weggooikosten heeft).
 */
export const bonusMinutes = (
    content: GameContent,
    hand: string[],
    size: GameSize | null,
) => {
    const cards = hand.map((instance) =>
        content.cards.find((c) => c.id === cardIdOf(instance)),
    );
    const bonuses = cards.flatMap((card) =>
        card?.effect.kind === "time-bonus"
            ? [valueForSize(card.effect.minutes, size)]
            : [],
    );
    const highest = bonuses.length ? Math.max(...bonuses) : 0;
    const copies = cards.filter(
        (card) => card?.effect.kind === "duplicate" && !card.cost?.discard,
    ).length;
    return bonuses.reduce((sum, m) => sum + m, 0) + copies * highest;
};

/**
 * Gooit de dobbelstenen van de willekeurige tijdbonussen in een hand (bij
 * het einde van de ronde). De uitkomst wordt bewaard in het resultaat.
 */
export const rollRandomBonuses = (
    content: GameContent,
    hand: string[],
    size: GameSize | null,
) =>
    hand.flatMap((instance) => {
        const card = content.cards.find((c) => c.id === cardIdOf(instance));
        if (card?.effect.kind !== "time-bonus-random") return [];
        const { dice, sides, minutesPerPip } = card.effect;
        let roll = 0;
        for (let i = 0; i < dice; i++) roll += randomInt(sides) + 1;
        return [
            {
                card: instance,
                roll,
                minutes: roll * valueForSize(minutesPerPip, size),
            },
        ];
    });

/**
 * Waarde van een time trap als hij op `at` afgaat: de basiswaarde plus een
 * vaste toename per volle stap sinds het leggen, begrensd door het maximum.
 */
export const trapMinutes = (
    effect: Extract<Effect, { kind: "time-trap" }>,
    size: GameSize | null,
    placedAt: number,
    at: number,
) => {
    const base = valueForSize(effect.minutes, size);
    const grow = effect.growMinutes && valueForSize(effect.growMinutes, size);
    const every =
        effect.growEveryMinutes && valueForSize(effect.growEveryMinutes, size);
    const steps =
        grow && every
            ? Math.floor(Math.max(0, at - placedAt) / (every * MINUTE))
            : 0;
    const total = base + steps * (grow || 0);
    const max = effect.maxMinutes && valueForSize(effect.maxMinutes, size);
    return max ? Math.min(total, max) : total;
};

/**
 * Percentage-tijdbonus: alleen het hoogste percentage in de hand telt (ze
 * stapelen niet), als deel van de totale verstopttijd (`seekingMs`, zonder
 * andere bonussen). Geeft minuten, op honderdsten afgerond.
 */
export const percentBonusMinutes = (
    content: GameContent,
    hand: string[],
    size: GameSize | null,
    seekingMs: number,
) => {
    const percents = hand.flatMap((instance) => {
        const card = content.cards.find((c) => c.id === cardIdOf(instance));
        return card?.effect.kind === "time-bonus-percent"
            ? [valueForSize(card.effect.percent, size)]
            : [];
    });
    if (!percents.length) return 0;
    const minutes = (seekingMs / MINUTE) * (Math.max(...percents) / 100);
    return Math.round(minutes * 100) / 100;
};

/** Laat een time trap afgaan: de opbrengst wordt nu vastgelegd. */
export const triggerTrap = (
    game: { content: GameContent | null; size: GameSize | null },
    round: Round,
    trapId: string,
    now: number,
    by: string | null,
): Round => {
    const trap = round.timeTraps.find((t) => t.id === trapId);
    const card = game.content?.cards.find(
        (c) => c.id === cardIdOf(trap?.card ?? ""),
    );
    if (!trap || card?.effect.kind !== "time-trap") return round;
    const minutes = trapMinutes(card.effect, game.size, trap.placedAt, now);
    return log(
        {
            ...round,
            timeTraps: round.timeTraps.map((t) =>
                t.id === trapId ? { ...t, triggeredAt: now, minutes } : t,
            ),
        },
        { at: now, by, kind: "time-trap-triggered" },
    );
};

/** Minuten van alle time traps die zijn afgegaan. */
export const trapBonusMinutes = (round: Round) =>
    round.timeTraps.reduce((sum, t) => sum + (t.minutes ?? 0), 0);

export const log = (round: Round, entry: LogEntry): Round => ({
    ...round,
    log: [...round.log, entry].slice(-500),
});
