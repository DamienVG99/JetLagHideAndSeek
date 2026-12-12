// Verbinding met de spelserver (server/): lobby, teams en het live delen van
// speelgebied en vragen tussen telefoons. Zonder spel werkt de app zoals altijd.
import { persistentAtom } from "@nanostores/persistent";
import * as turf from "@turf/turf";
import { atom, computed } from "nanostores";
import { toast } from "react-toastify";

import { locale, t } from "@/i18n";
import {
    additionalMapGeoLocations,
    displayHidingZonesOptions,
    followMe,
    hiderMode,
    hidingRadius,
    hidingRadiusUnits,
    leafletMapContext,
    mapGeoJSON,
    mapGeoLocation,
    polyGeoJSON,
    questions,
} from "@/lib/context";
import { hiderifyQuestion } from "@/maps";
import { getOverpassData } from "@/maps/api";
import { questionSchema, questionsSchema } from "@/maps/schema";

export type GamePlayer = { id: string; name: string; teamId: string | null };
export type GameTeam = { id: string; name: string };
export type GameCard = {
    instance: string;
    id: string;
    type: "time-bonus" | "powerup" | "curse" | "unknown";
    title: string;
    text?: string;
    effect?: { kind: string; [key: string]: unknown };
    cost?: { discard: number } | null;
};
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
    /** Foto-vraag: waar de foto van moet zijn. */
    text?: string;
    /** Foto-vraag: het antwoord (op te halen met `fetchPhoto`). */
    photo?: { id: string; type: string };
};
export type GameCurse = {
    id: string;
    card: GameCard;
    playedBy: string;
    playedAt: number;
    endsAt: number | null;
    blocksQuestions: boolean;
    requiresCompletion: boolean;
    completionClaim: { at: number; by: string } | null;
    completedAt: number | null;
};
/** Loopt deze curse nog? (zelfde regel als de server) */
export const curseActive = (curse: GameCurse, now: number) =>
    curse.completedAt === null &&
    (curse.endsAt !== null ? now < curse.endsAt : curse.requiresCompletion);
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
        | "curse-done-claim"
        | "curse-done"
        | "curse-done-reject";
    questionKey?: number;
    late?: boolean;
    count: number | null;
    cards: GameCard[] | null;
    /** Gespeelde kaart: voor iedereen zichtbaar. */
    played: GameCard | null;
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
    asked: AskedQuestion[];
    deckCount: number;
    discardCount: number;
    handCount: number;
    handLimit: number | null;
    curses: GameCurse[];
    /** Alleen voor het verstopteam. */
    hand: GameCard[] | null;
    offer: {
        keep: number;
        count: number;
        questionKey: number;
        cards: GameCard[] | null;
    } | null;
    log: LogEntry[];
};
export type RoundResult = {
    number: number;
    hiderTeamId: string;
    startedAt: number;
    hidingEndsAt: number;
    endedAt: number;
    seekingMs: number;
    bonusMinutes: number;
    finalHand: GameCard[];
    scoreMs: number;
    asked: AskedQuestion[];
    /** Gestelde vragen van die ronde (voor de tijdlijn op de kaart). */
    questions?: unknown[];
    hiderLocation?: { lat: number; lng: number } | null;
    log: LogEntry[];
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
        categories: Record<
            string,
            { draw: number; keep: number; answerMinutes: number }
        >;
    } | null;
    round: GameRound | null;
    results: RoundResult[];
    options?: {
        shareLocations: boolean;
        chat: boolean;
        stopFilters?: string[];
        /** Straal van het verstopgebied voor dit spel; null = standaard. */
        hidingZone?: HidingZone | null;
    };
    messages?: GameMessage[];
};
type GameMap = {
    location: unknown;
    additional: unknown;
    poly: unknown;
};
type Session = { code: string; token: string; playerId: string };

export const gameSession = persistentAtom<Session | null>("gameSession", null, {
    encode: JSON.stringify,
    decode: JSON.parse,
});
export const gameState = atom<GameState | null>(null);
export const gameConnection = atom<"offline" | "connecting" | "connected">(
    "offline",
);

export const me = computed([gameState, gameSession], (game, session) =>
    game && session
        ? game.players.find((p) => p.id === session.playerId)
        : null,
);
/** Verschil tussen de klok van de server en die van deze telefoon. */
let clockOffset = 0;
/** Servertijd, elke seconde bijgewerkt (voor aftelklokken). */
export const serverNow = atom(Date.now());
if (typeof window !== "undefined") {
    setInterval(() => serverNow.set(Date.now() + clockOffset), 1000);
}

export const formatDuration = (ms: number) => {
    const total = Math.max(0, Math.round(ms / 1000));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const sec = String(total % 60).padStart(2, "0");
    return h ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
};

/** Ronde loopt en ik zoek: ik mag vragen aanpassen. */
const canEditQuestions = (game: GameState | null) =>
    !!game &&
    game.status === "playing" &&
    game.role === "seeker" &&
    !!game.round &&
    game.round.endedAt === null;

export const isHost = computed(
    [gameState, gameSession],
    (game, session) => !!game && !!session && game.hostId === session.playerId,
);

const API = `${import.meta.env.BASE_URL.replace(/\/$/, "")}/api`;

class ApiError extends Error {
    status: number;
    constructor(message: string, status: number) {
        super(message);
        this.status = status;
    }
}

const request = async (
    path: string,
    body?: unknown,
    token?: string,
    method?: string,
): Promise<any> => {
    const res = await fetch(API + path, {
        method: method ?? (body === undefined ? "GET" : "POST"),
        headers: {
            "Content-Type": "application/json",
            // De server antwoordt in de taal van de app (keuze in Opties)
            "Accept-Language": locale,
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
        throw new ApiError(data.error ?? `Fout ${res.status}`, res.status);
    }
    return data;
};

// ---------- Synchroniseren ----------

const currentMap = (): GameMap => ({
    location: mapGeoLocation.get(),
    additional: additionalMapGeoLocations.get(),
    poly: polyGeoJSON.get(),
});

/** Laatst bekende stand van de server, om eigen wijzigingen te herkennen. */
let lastQuestions = "";
let lastMap = "";
let applyingRemote = false;
/** Vraagwijzigingen die offline niet verstuurd konden worden. */
let unsentQuestions = false;

const applyRemote = (game: GameState) => {
    applyingRemote = true;
    try {
        if (game.map) {
            const mapJson = JSON.stringify(game.map);
            if (mapJson !== lastMap) {
                lastMap = mapJson;
                if (mapJson !== JSON.stringify(currentMap())) {
                    mapGeoLocation.set(game.map.location as any);
                    additionalMapGeoLocations.set(
                        (game.map.additional as any) ?? [],
                    );
                    polyGeoJSON.set((game.map.poly as any) ?? null);
                    mapGeoJSON.set(null); // opnieuw berekenen
                }
            }
        }
        const questionsJson = JSON.stringify(game.questions);
        // Eigen wijzigingen die nog onderweg zijn niet overschrijven.
        if (questionsJson !== lastQuestions && !unsentQuestions) {
            lastQuestions = questionsJson;
            if (questionsJson !== JSON.stringify(questions.get())) {
                const parsed = questionsSchema.safeParse(game.questions);
                if (parsed.success) questions.set(parsed.data);
                else
                    console.warn("Vragen van de server ongeldig", parsed.error);
            }
        }
    } finally {
        applyingRemote = false;
    }
};

const debounce = (fn: () => void, ms: number) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    return () => {
        clearTimeout(timer);
        timer = setTimeout(fn, ms);
    };
};

/** Stuurt de vragen; offline blijven ze bewaard tot er weer verbinding is. */
const sendQuestions = async () => {
    lastQuestions = JSON.stringify(questions.get());
    const result = await sendAction(
        { type: "set-questions", questions: questions.get() },
        {
            offlineMessage:
                "No connection: your question changes are sent when you are back online.",
        },
    );
    unsentQuestions = result === "offline";
    return result === true;
};

const pushQuestions = debounce(() => {
    if (!canEditQuestions(gameState.get())) return;
    if (JSON.stringify(questions.get()) === lastQuestions && !unsentQuestions) {
        return;
    }
    sendQuestions();
}, 400);

/** Vragen direct naar de server sturen (bijv. vlak voor het stellen). */
export const pushQuestionsNow = async () => {
    if (!canEditQuestions(gameState.get())) return true;
    if (JSON.stringify(questions.get()) === lastQuestions && !unsentQuestions) {
        return true;
    }
    return sendQuestions();
};

// ---------- Live GPS ----------
// Tijdens een spel houdt de app één GPS-watch bij. Vragen stellen en hider
// mode gebruiken die positie, zodat er nooit op een nieuwe fix gewacht wordt.

type Position = {
    latitude: number;
    longitude: number;
    /** Nauwkeurigheid in meters (straal), zoals de telefoon die opgeeft. */
    accuracy: number | null;
    at: number;
};
let livePosition: Position | null = null;
let liveWatch: number | null = null;
const positionListeners = new Set<(position: Position) => void>();

/** De ronde die als tijdlijn op de kaart staat (of null). */
export const replayRound = atom<RoundResult | null>(null);

/** Live posities van teamgenoten (als delen aan staat). */
export const teamPositions = atom<TeamPosition[]>([]);

/** Eigen positie naar de server, voor teamgenoten (niet vaker dan nodig). */
let lastSent: { lat: number; lng: number; at: number } | null = null;
const sharePosition = ({ latitude, longitude }: Position) => {
    const game = gameState.get();
    const session = gameSession.get();
    if (
        !game ||
        !session ||
        game.status !== "playing" ||
        !game.options?.shareLocations
    ) {
        return;
    }
    const now = Date.now();
    const moved = lastSent
        ? turf.distance([lastSent.lng, lastSent.lat], [longitude, latitude], {
              units: "meters",
          })
        : Infinity;
    // Elke 20 m, en minstens elke minuut als levensteken
    if (lastSent && moved < 20 && now - lastSent.at < 60_000) return;
    lastSent = { lat: latitude, lng: longitude, at: now };
    request(
        `/games/${session.code}/position`,
        { lat: latitude, lng: longitude },
        session.token,
    ).catch(() => {
        lastSent = null;
    });
};

const startLiveGps = () => {
    if (liveWatch !== null || typeof navigator === "undefined") return;
    if (!navigator.geolocation) return;
    liveWatch = navigator.geolocation.watchPosition(
        ({ coords }) => {
            livePosition = {
                latitude: coords.latitude,
                longitude: coords.longitude,
                accuracy: Number.isFinite(coords.accuracy)
                    ? coords.accuracy
                    : null,
                at: Date.now(),
            };
            positionListeners.forEach((listener) => listener(livePosition!));
            sharePosition(livePosition);
        },
        () => {},
        { enableHighAccuracy: true, maximumAge: 10_000 },
    );
};

/** Waar ik nu ben (voor de tijdlijn na de ronde), of null. */
export const lastKnownPosition = () =>
    activeLock()
        ? { lat: activeLock()!.lat, lng: activeLock()!.lng }
        : livePosition && Date.now() - livePosition.at < 5 * 60_000
          ? { lat: livePosition.latitude, lng: livePosition.longitude }
          : null;

const stopLiveGps = () => {
    if (liveWatch !== null) navigator.geolocation?.clearWatch(liveWatch);
    liveWatch = null;
    livePosition = null;
    lastSent = null;
    teamPositions.set([]);
};

/** Huidige GPS-positie (de live positie als die recent is), of null. */
export const currentPosition = async (): Promise<{
    latitude: number;
    longitude: number;
    /** Nauwkeurigheid in meters, of null als onbekend. */
    accuracy: number | null;
} | null> => {
    if (livePosition && Date.now() - livePosition.at < 60_000) {
        return livePosition;
    }
    if (typeof navigator === "undefined" || !navigator.geolocation) {
        return null;
    }
    return new Promise((resolve) => {
        const timer = setTimeout(() => resolve(null), 10_000);
        navigator.geolocation.getCurrentPosition(
            ({ coords }) => {
                clearTimeout(timer);
                resolve({
                    latitude: coords.latitude,
                    longitude: coords.longitude,
                    accuracy: Number.isFinite(coords.accuracy)
                        ? coords.accuracy
                        : null,
                });
            },
            () => {
                clearTimeout(timer);
                resolve(null);
            },
            { enableHighAccuracy: true, timeout: 10_000, maximumAge: 30_000 },
        );
    });
};

const pushMap = debounce(() => {
    if (!gameState.get() || !isHost.get()) return;
    const map = currentMap();
    const json = JSON.stringify(map);
    if (json === lastMap) return;
    lastMap = json;
    sendAction({ type: "set-map", map });
}, 400);

let listening = false;
const listenForLocalChanges = () => {
    if (listening) return;
    listening = true;
    questions.listen(() => {
        if (!applyingRemote && gameSession.get()) pushQuestions();
    });
    for (const store of [
        mapGeoLocation,
        additionalMapGeoLocations,
        polyGeoJSON,
    ]) {
        store.listen(() => {
            if (!applyingRemote && gameSession.get()) pushMap();
        });
    }
};

// ---------- Hider mode ----------
// Wie in het verstopteam zit, speelt in hider mode op de eigen GPS-locatie:
// de app berekent dan de antwoorden. Daarbuiten zet het spel hem weer uit.

let hiderModeByGame = false;
/** Er is een echte GPS-positie (niet alleen het midden van de kaart). */
let hasGpsFix = false;

const followPosition = ({ latitude, longitude }: Position) => {
    hasGpsFix = true;
    // Na de verstoptijd staat de verstopper vast op een halte.
    if (activeLock()) return;
    const current = hiderMode.get();
    const moved =
        current === false
            ? Infinity
            : turf.distance(
                  [current.longitude, current.latitude],
                  [longitude, latitude],
                  { units: "meters" },
              );
    // Alleen bij echte verplaatsing: elke update rekent de kaart opnieuw.
    if (moved > 25 || !hasGpsFix) hiderMode.set({ latitude, longitude });
};

// ---------- Verstopper vastzetten op een halte ----------
// Na de verstoptijd ligt de plek van de verstopper vast: het dichtstbijzijnde
// station of de dichtstbijzijnde halte (de soorten die de spelleider koos).
// Antwoorden worden dan vanaf die plek berekend, niet meer vanaf de GPS.

export type HiderLock = {
    code: string;
    round: number;
    /** null: losgemaakt (move-kaart), wacht op opnieuw vastzetten. */
    stop: { lat: number; lng: number; name: string; distanceM: number } | null;
};

export const hiderLock = persistentAtom<HiderLock | null>("hiderLock", null, {
    encode: JSON.stringify,
    decode: JSON.parse,
});

/** Het vaste punt voor de huidige ronde, of null. */
const activeLock = () => {
    const lock = hiderLock.get();
    const game = gameState.get();
    if (!lock || !game?.round) return null;
    if (lock.code !== game.code || lock.round !== game.round.number)
        return null;
    return lock.stop;
};

let locking = false;
let lockAttempts = 0;
const MAX_LOCK_ATTEMPTS = 5;

/** Zoekt de dichtstbijzijnde halte en zet de verstopper daar vast. */
export const lockAtNearestStop = async () => {
    const game = gameState.get();
    const round = game?.round;
    if (!game || !round || locking) return;
    locking = true;
    try {
        const here =
            livePosition ??
            (hiderMode.get() !== false
                ? (hiderMode.get() as { latitude: number; longitude: number })
                : null);
        if (!here) {
            toast.warn(t("No location: cannot lock you at a stop yet."));
            return;
        }
        const filters = game.options?.stopFilters?.length
            ? game.options.stopFilters
            : ["[railway=station]"];
        const zone = game.rules?.hidingZone;
        const zoneMeters = zone
            ? turf.convertLength(zone.radius, zone.unit, "meters")
            : 1000;
        // Ruim zoeken; de dichtstbijzijnde telt.
        const around = Math.max(1500, zoneMeters * 3);
        const query = `[out:json][timeout:25];(${filters
            .map(
                (f) =>
                    `nwr${f}(around:${Math.round(around)},${here.latitude},${here.longitude});`,
            )
            .join("")});out center;`;
        const data: any = await getOverpassData(
            query,
            t("Finding the nearest stop..."),
        );
        let best: HiderLock["stop"] = null;
        for (const element of data?.elements ?? []) {
            const lat = element.lat ?? element.center?.lat;
            const lng = element.lon ?? element.center?.lon;
            if (typeof lat !== "number" || typeof lng !== "number") continue;
            const distanceM = turf.distance(
                [here.longitude, here.latitude],
                [lng, lat],
                { units: "meters" },
            );
            if (!best || distanceM < best.distanceM) {
                best = {
                    lat,
                    lng,
                    name: element.tags?.name ?? t("Unnamed stop"),
                    distanceM,
                };
            }
        }
        if (!best && ++lockAttempts < MAX_LOCK_ATTEMPTS) {
            // Lege uitkomst is vaak een haperende Overpass-server: straks
            // opnieuw proberen (maybeLock), niet meteen op de GPS vastzetten.
            return;
        }
        if (!best) {
            // Ook na herhaald zoeken geen halte: dan de huidige plek.
            best = {
                lat: here.latitude,
                lng: here.longitude,
                name: t("Your location (no stop found)"),
                distanceM: 0,
            };
            toast.warn(t("No stop found nearby: locked at your location."));
        } else if (zone && best.distanceM > zoneMeters) {
            toast.warn(
                t(
                    "You are {distance} m from {stop}, outside its hiding zone.",
                    { distance: Math.round(best.distanceM), stop: best.name },
                ),
            );
        }
        lockAttempts = 0;
        // Een andere telefoon van het team kan al vastgezet hebben tijdens het zoeken.
        if (gameState.get()?.round?.hiderStop) return;
        // De server bewaart de plek; syncHiderStop zet hem daarna lokaal vast.
        const sent = await sendAction({
            type: "set-hider-stop",
            lat: best.lat,
            lng: best.lng,
            name: best.name,
        });
        if (sent !== true) return;
        hiderLock.set({ code: game.code, round: round.number, stop: best });
        hiderMode.set({ latitude: best.lat, longitude: best.lng });
        toast.info(t("Locked at {stop}.", { stop: best.name }));
    } finally {
        locking = false;
    }
};

/** Na de verstoptijd automatisch vastzetten (één keer per ronde). */
const maybeLock = () => {
    const game = gameState.get();
    const round = game?.round;
    if (
        !game ||
        !round ||
        game.role !== "hider" ||
        game.status !== "playing" ||
        round.endedAt !== null ||
        serverNow.get() < round.hidingEndsAt
    ) {
        return;
    }
    const lock = hiderLock.get();
    const sameRound = lock?.code === game.code && lock.round === round.number;
    if (round.hiderStop) return;
    // Losgemaakt door een move-kaart: de verstopper zet zelf opnieuw vast.
    if (sameRound) return;
    lockAtNearestStop();
};
if (typeof window !== "undefined") setInterval(maybeLock, 3000);

/** Move-kaart van het eigen team: los, tot opnieuw vastzetten. */
const releaseOnMove = (previous: GameState | null, game: GameState) => {
    const before = previous?.round;
    const after = game.round;
    if (game.role !== "hider" || !before || !after) return;
    if (before.number !== after.number) return;
    const moved = after.log
        .slice(before.log.length)
        .some(
            (entry) =>
                entry.kind === "play" && entry.played?.effect?.kind === "move",
        );
    if (!moved) return;
    hiderLock.set({ code: game.code, round: after.number, stop: null });
    toast.info(
        t("Move: go to your new spot, then lock yourself at the nearest stop."),
    );
};

/**
 * De server bewaart de vaste plek van het verstopteam: alle telefoons van het
 * team nemen die over, ook na opnieuw laden of op een andere telefoon.
 */
const syncHiderStop = (game: GameState) => {
    const round = game.round;
    if (game.role !== "hider" || !round || round.endedAt !== null) return;
    const lock = hiderLock.get();
    const same = lock?.code === game.code && lock.round === round.number;
    const stop = round.hiderStop;
    if (stop) {
        if (same && lock.stop?.lat === stop.lat && lock.stop.lng === stop.lng) {
            return;
        }
        hiderLock.set({
            code: game.code,
            round: round.number,
            stop: { ...stop, distanceM: 0 },
        });
        hiderMode.set({ latitude: stop.lat, longitude: stop.lng });
    } else if (same && lock.stop) {
        // Lokale plek die de server niet kent (oudere versie): opnieuw vastzetten.
        hiderLock.set(null);
    }
};

/** Spelinstellingen ook in de kaart-app: straal en soorten haltes. */
const syncZoneSettings = (game: GameState) => {
    if (game.status !== "playing") return;
    const zone = game.rules?.hidingZone;
    if (zone) {
        if (hidingRadius.get() !== zone.radius) hidingRadius.set(zone.radius);
        if (hidingRadiusUnits.get() !== zone.unit) {
            hidingRadiusUnits.set(zone.unit);
        }
    }
    const filters = game.options?.stopFilters;
    if (
        filters?.length &&
        JSON.stringify(displayHidingZonesOptions.get()) !==
            JSON.stringify(filters)
    ) {
        displayHidingZonesOptions.set(filters);
    }
};

/** Veld met het antwoord, per soort vraag. */
const ANSWER_FIELD: Record<string, string> = {
    radius: "within",
    thermometer: "warmer",
    matching: "same",
    measuring: "hiderCloser",
    tentacles: "location",
};

/**
 * Het antwoord op een gestelde vraag, uitgerekend vanaf de locatie van de
 * verstopper (hider mode). De verstopper verstuurt het zelf, binnen de
 * antwoordtijd. Null als er geen locatie is of het niet lukt.
 */
export const computeAnswer = async (
    key: number,
): Promise<{ answer: unknown; fromGps: boolean } | null> => {
    const game = gameState.get();
    if (!game || hiderMode.get() === false) return null;
    const parsed = questionSchema.safeParse(
        game.questions.find((q: any) => q?.key === key),
    );
    if (!parsed.success) {
        console.warn("Question not understood", parsed.error);
        return null;
    }
    const question = structuredClone(parsed.data);
    // Gestelde vragen liggen vast; hider mode rekent alleen "losse" vragen door.
    question.data.drag = true;
    await hiderifyQuestion(question);
    const answer = (question.data as any)[ANSWER_FIELD[question.id]];
    return answer === undefined ? null : { answer, fromGps: hasGpsFix };
};

const startHiderMode = () => {
    if (hiderModeByGame) return;
    hiderModeByGame = true;
    const lock = activeLock();
    if (lock) {
        hiderMode.set({ latitude: lock.lat, longitude: lock.lng });
    } else if (livePosition) {
        followPosition(livePosition);
    } else if (hiderMode.get() === false) {
        const center = leafletMapContext.get()?.getCenter();
        hiderMode.set({
            latitude: center?.lat ?? 0,
            longitude: center?.lng ?? 0,
        });
    }
    positionListeners.add(followPosition);
    if (typeof navigator === "undefined" || !navigator.geolocation) {
        toast.info(t("Hider mode is on. Set your location in the options."));
    }
};

const stopHiderMode = () => {
    if (!hiderModeByGame) return;
    hiderModeByGame = false;
    hasGpsFix = false;
    positionListeners.delete(followPosition);
    hiderMode.set(false);
};

// Tijdens een spel ziet iedereen zijn eigen live locatie op de kaart.
let followMeByGame = false;
const syncLiveLocation = (game: GameState | null) => {
    const playing = !!game && game.status === "playing";
    if (playing) startLiveGps();
    else stopLiveGps();
    if (playing && !followMeByGame && !followMe.get()) {
        followMeByGame = true;
        followMe.set(true);
    } else if (!playing && followMeByGame) {
        followMeByGame = false;
        followMe.set(false);
    }
};

const syncHiderMode = (game: GameState | null) => {
    if (typeof window === "undefined") return;
    syncLiveLocation(game);
    const hiding =
        !!game &&
        game.status === "playing" &&
        game.role === "hider" &&
        !!game.round &&
        game.round.endedAt === null;
    if (hiding) startHiderMode();
    else stopHiderMode();
};

// ---------- Live verbinding ----------

let socket: WebSocket | null = null;
let retry = 0;
let retryTimer: ReturnType<typeof setTimeout> | undefined;

/** Meld nieuwe gespeelde kaarten en curses aan iedereen. */
const announcePlays = (previous: GameState | null, game: GameState) => {
    const before = previous?.round;
    const after = game.round;
    if (!before || !after || before.number !== after.number) return;
    const me = gameSession.get()?.playerId;
    for (const entry of after.log.slice(before.log.length)) {
        if (entry.kind !== "play" || !entry.played || entry.by === me) {
            continue;
        }
        const who =
            game.players.find((p) => p.id === entry.by)?.name ?? "The hiders";
        const text = `${who} played "${entry.played.title}"`;
        if (entry.played.type === "curse") toast.warn(text);
        else toast.info(text);
    }
};

/** Nieuwe berichten van anderen als melding in beeld. */
const announceMessages = (previous: GameState | null, game: GameState) => {
    if (!previous?.messages || !game.messages) return;
    const seen = new Set(previous.messages.map((m) => m.id));
    const me = gameSession.get()?.playerId;
    for (const message of game.messages) {
        if (seen.has(message.id) || message.from === me) continue;
        const who =
            game.players.find((p) => p.id === message.from)?.name ?? "?";
        toast.info(`💬 ${who}: ${message.text}`, { toastId: message.id });
        unreadMessages.set(unreadMessages.get() + 1);
    }
};

/** Berichten die nog niet bekeken zijn (voor het bolletje bij Chat). */
export const unreadMessages = atom(0);

const setState = (game: GameState) => {
    const previous = gameState.get();
    announcePlays(previous, game);
    announceMessages(previous, game);
    releaseOnMove(previous, game);
    if (typeof game.serverNow === "number") {
        clockOffset = game.serverNow - Date.now();
        serverNow.set(game.serverNow);
    }
    gameState.set(game);
    applyRemote(game);
    syncHiderMode(game);
    syncHiderStop(game);
    syncZoneSettings(game);
    // De spelleider zet het speelgebied van zijn telefoon in het spel.
    if (!game.map && isHost.get() && previous?.map !== game.map) pushMap();
};

/** Laatste bericht van de server; zonder levensteken is de verbinding dood. */
let lastMessageAt = 0;
const SILENCE_MS = 60_000;

/** Meteen opnieuw verbinden (terug online, app weer zichtbaar). */
const reconnectNow = () => {
    if (!gameSession.get()) return;
    if (socket && socket.readyState === WebSocket.OPEN) return;
    clearTimeout(retryTimer);
    retry = 0;
    connect();
};

let watching = false;
const watchConnection = () => {
    if (watching || typeof window === "undefined") return;
    watching = true;
    window.addEventListener("online", reconnectNow);
    // Geen netwerk: de verbinding is weg, ook als de socket dat nog niet weet.
    window.addEventListener("offline", () => socket?.close());
    document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible") reconnectNow();
    });
    setInterval(() => {
        // Telefoons houden na een netwerkwissel soms een dode verbinding "open".
        if (
            socket?.readyState === WebSocket.OPEN &&
            Date.now() - lastMessageAt > SILENCE_MS
        ) {
            socket.close();
        }
    }, 10_000);
};

const connect = () => {
    watchConnection();
    const session = gameSession.get();
    if (!session || typeof window === "undefined") return;
    socket?.close();
    gameConnection.set("connecting");
    const url = new URL(
        `${API}/games/${session.code}/ws?token=${encodeURIComponent(session.token)}`,
        window.location.href,
    );
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    const ws = new WebSocket(url);
    socket = ws;
    ws.onopen = () => {
        retry = 0;
        lastMessageAt = Date.now();
        gameConnection.set("connected");
        // Wat offline is blijven liggen alsnog versturen.
        if (unsentQuestions) sendQuestions();
    };
    ws.onmessage = (event) => {
        lastMessageAt = Date.now();
        const message = JSON.parse(String(event.data));
        if (message.type === "state") setState(message.game);
        if (message.type === "positions") {
            teamPositions.set(message.positions ?? []);
        }
        if (message.type === "ping" && typeof message.serverNow === "number") {
            clockOffset = message.serverNow - Date.now();
        }
    };
    ws.onclose = (event) => {
        if (socket !== ws) return;
        socket = null;
        gameConnection.set("offline");
        if (event.code === 4403) {
            toast.info(t("You were removed from the game"));
            return leaveGame();
        }
        if (!gameSession.get()) return;
        // Opnieuw proberen; bij een ongeldige sessie zegt de API dat.
        request(`/games/${session.code}`, undefined, session.token)
            .then(({ game }) => setState(game))
            .catch((error) => {
                if (
                    error instanceof ApiError &&
                    [401, 404].includes(error.status)
                ) {
                    toast.info(error.message);
                    leaveGame();
                }
            });
        retryTimer = setTimeout(connect, Math.min(1000 * 2 ** retry++, 15000));
    };
};

// ---------- Acties ----------

// ---------- Meldingen (Web Push) ----------

/** Deze telefoon wil meldingen van het spel. */
export const notificationsOn = persistentAtom<boolean>(
    "gameNotifications",
    false,
    { encode: JSON.stringify, decode: JSON.parse },
);

export const pushSupported = () =>
    typeof window !== "undefined" &&
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    "Notification" in window;

const isIos = () =>
    typeof navigator !== "undefined" &&
    /iPad|iPhone|iPod/.test(navigator.userAgent);

const base64ToBytes = (value: string) => {
    const padded = (value + "=".repeat((4 - (value.length % 4)) % 4))
        .replace(/-/g, "+")
        .replace(/_/g, "/");
    return Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
};

/**
 * De service worker van de app (sw.js, met de meldingen uit push-sw.js).
 * Zonder die worker (bijv. tijdens ontwikkelen) alleen push-sw.js.
 */
const serviceWorker = async () => {
    const ready = await Promise.race([
        navigator.serviceWorker.ready,
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 5000)),
    ]);
    if (ready) return ready;
    const registration = await navigator.serviceWorker.register(
        `${import.meta.env.BASE_URL.replace(/\/?$/, "/")}push-sw.js`,
    );
    if (registration.active) return registration;
    const worker = registration.installing ?? registration.waiting;
    await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(
            () => reject(new Error("service worker not ready")),
            10_000,
        );
        worker?.addEventListener("statechange", () => {
            if (worker.state === "activated") {
                clearTimeout(timer);
                resolve();
            }
        });
    });
    return registration;
};

/** Meldt deze telefoon aan voor meldingen van het huidige spel. */
const subscribePush = async () => {
    const session = gameSession.get();
    if (!session) return;
    const registration = await serviceWorker();
    const { key } = await request("/push/key");
    const subscription =
        (await registration.pushManager.getSubscription()) ??
        (await registration.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: base64ToBytes(key),
        }));
    await request(
        `/games/${session.code}/push`,
        { subscription: subscription.toJSON(), lang: locale },
        session.token,
    );
};

export const enableNotifications = async () => {
    if (!pushSupported()) {
        toast.info(
            isIos()
                ? "On iPhone, add the app to your home screen first (Share, Add to Home Screen) and open it from there."
                : "This browser cannot show notifications.",
        );
        return false;
    }
    if ((await Notification.requestPermission()) !== "granted") {
        toast.info(
            t(
                "Notifications are blocked. Allow them for this site in your browser settings.",
            ),
        );
        return false;
    }
    try {
        await subscribePush();
        notificationsOn.set(true);
        toast.success(t("Notifications are on for this phone."));
        return true;
    } catch (error) {
        console.warn(error);
        toast.error(t("Could not turn on notifications."));
        return false;
    }
};

export const disableNotifications = async () => {
    notificationsOn.set(false);
    try {
        const registration = await serviceWorker();
        const subscription = await registration.pushManager.getSubscription();
        const session = gameSession.get();
        if (subscription && session) {
            await request(
                `/games/${session.code}/push`,
                { endpoint: subscription.endpoint },
                session.token,
                "DELETE",
            );
        }
        await subscription?.unsubscribe();
    } catch (error) {
        console.warn(error);
    }
};

/** Bij een (ander) spel: aanmelding meenemen als meldingen aanstaan. */
const resumeNotifications = () => {
    if (
        notificationsOn.get() &&
        pushSupported() &&
        Notification.permission === "granted"
    ) {
        subscribePush().catch((error) => console.warn(error));
    }
};

const start = (session: Session, game: GameState) => {
    gameSession.set(session);
    resumeNotifications();
    // Bij een nieuw spel geldt de stand van de server.
    lastQuestions = "";
    lastMap = "";
    setState(game);
    listenForLocalChanges();
    connect();
};

export type GroupStanding = {
    group: { code: string; name: string };
    teams: {
        names: string[];
        members: string[];
        rounds: number;
        bestMs: number;
        totalMs: number;
    }[];
    players: {
        name: string;
        rounds: number;
        bestMs: number;
        totalMs: number;
    }[];
    games: {
        code: string;
        startedAt: number;
        results: {
            round: number;
            teamName: string;
            members: string[];
            scoreMs: number;
        }[];
    }[];
};

const cleanCode = (code: string) =>
    code.toUpperCase().replace(/[^A-Z0-9]/g, "");

/** Maakt een nieuwe speelgroep; geeft zijn naam en code. */
export const createGroup = async (
    name: string,
): Promise<{ code: string; name: string }> =>
    (await request("/groups", { name })).group;

/** Eindstand van een speelgroep over alle gekoppelde spellen. */
export const fetchStanding = (code: string): Promise<GroupStanding> =>
    request(`/groups/${cleanCode(code)}`);

/** Spelleider: koppelt dit spel aan een speelgroep (null = losmaken). */
export const setGameGroup = async (groupCode: string | null) => {
    const session = gameSession.get();
    if (!session) return;
    const { game } = await request(
        `/games/${session.code}/group`,
        { groupCode: groupCode ? cleanCode(groupCode) : null },
        session.token,
    );
    setState(game);
};

export const createGame = async (name: string, groupCode?: string) => {
    const { token, playerId, game } = await request("/games", {
        name,
        groupCode: groupCode ? cleanCode(groupCode) : undefined,
    });
    start({ code: game.code, token, playerId }, game);
};

export const joinGame = async (code: string, name: string) => {
    const clean = code.toUpperCase().replace(/[^A-Z0-9]/g, "");
    const { token, playerId, game } = await request(`/games/${clean}/join`, {
        name,
    });
    start({ code: game.code, token, playerId }, game);
};

export const leaveGame = () => {
    clearTimeout(retryTimer);
    const ws = socket;
    socket = null;
    ws?.close();
    gameSession.set(null);
    gameState.set(null);
    syncHiderMode(null);
    gameConnection.set("offline");
};

/**
 * Stuurt een actie. Geeft true bij succes, "offline" zonder verbinding
 * (dan is er niets gebeurd) en false als de server het weigerde.
 */
export const sendAction = async (
    action: Record<string, unknown>,
    { offlineMessage }: { offlineMessage?: string } = {},
): Promise<boolean | "offline"> => {
    const session = gameSession.get();
    if (!session) return false;
    try {
        const { game } = await request(
            `/games/${session.code}/actions`,
            { action },
            session.token,
        );
        // De live verbinding stuurt het ook, maar zo is het direct zichtbaar.
        if (game.version >= (gameState.get()?.version ?? 0)) setState(game);
        return true;
    } catch (error: any) {
        if (!(error instanceof ApiError)) {
            toast.warn(
                offlineMessage ??
                    "No connection: this was not sent. Try again when you are back online.",
                { toastId: "game-offline" },
            );
            // De live verbinding is dan ook verdacht: opnieuw opbouwen.
            if (socket?.readyState === WebSocket.OPEN) socket.close();
            else reconnectNow();
            return "offline";
        }
        toast.error(error.message, { toastId: "game-action" });
        return false;
    }
};

/** Stuurt een foto als antwoord op de openstaande foto-vraag. */
export const uploadPhoto = async (
    key: number,
    photo: Blob,
): Promise<boolean> => {
    const session = gameSession.get();
    if (!session) return false;
    try {
        const res = await fetch(
            `${API}/games/${session.code}/photos?key=${key}`,
            {
                method: "POST",
                headers: {
                    "Content-Type": photo.type,
                    "Accept-Language": locale,
                    Authorization: `Bearer ${session.token}`,
                },
                body: photo,
            },
        );
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
            toast.error(data.error ?? `Fout ${res.status}`, {
                toastId: "game-action",
            });
            return false;
        }
        if (data.game.version >= (gameState.get()?.version ?? 0)) {
            setState(data.game);
        }
        return true;
    } catch {
        toast.warn(
            "No connection: this was not sent. Try again when you are back online.",
            { toastId: "game-offline" },
        );
        return false;
    }
};

const photoUrls = new Map<string, Promise<string>>();

/** Haalt een foto op (met je token) en geeft een adres voor <img>. */
export const fetchPhoto = (id: string): Promise<string> => {
    const session = gameSession.get();
    if (!session) return Promise.reject(new Error("No game"));
    const cacheKey = `${session.code}/${id}`;
    if (!photoUrls.has(cacheKey)) {
        photoUrls.set(
            cacheKey,
            fetch(`${API}/games/${session.code}/photos/${id}`, {
                headers: { Authorization: `Bearer ${session.token}` },
            }).then(async (res) => {
                if (!res.ok) throw new Error(String(res.status));
                return URL.createObjectURL(await res.blob());
            }),
        );
        // Mislukt (bijv. al opgeruimd): later opnieuw proberen mag.
        photoUrls.get(cacheKey)!.catch(() => photoUrls.delete(cacheKey));
    }
    return photoUrls.get(cacheKey)!;
};

/** Bij het openen van de app: terug in het spel waar deze telefoon in zat. */
export const resumeGame = () => {
    const session = gameSession.get();
    if (!session) return;
    listenForLocalChanges();
    request(`/games/${session.code}`, undefined, session.token)
        .then(({ game }) => {
            setState(game);
            connect();
            resumeNotifications();
        })
        .catch((error) => {
            if (
                error instanceof ApiError &&
                [401, 404].includes(error.status)
            ) {
                leaveGame();
            } else {
                connect();
            }
        });
};

export type ContentSummary = {
    ok: boolean;
    errors: string[];
    deckSize?: number;
    byType?: Record<string, number>;
    sizes?: { size: GameSize; hidingMinutes: number }[];
    /** Standaardstraal van het verstopgebied (beheerpagina). */
    hidingZone?: HidingZone | null;
    baseDeckSize?: number;
    expansions?: { id: string; name: string; cards: number }[];
};

/** Of de kaarten en regels op de server in orde zijn (zonder kaartteksten). */
export const fetchContentSummary = (): Promise<ContentSummary> =>
    request("/content");

export const shareLink = (code: string) => {
    const url = new URL(window.location.href);
    url.search = "";
    url.hash = "";
    url.searchParams.set("game", code);
    return url.toString();
};
