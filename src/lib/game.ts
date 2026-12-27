// Verbinding met de spelserver (server/): lobby, teams en het live delen van
// speelgebied en vragen tussen telefoons. Zonder spel werkt de app zoals altijd.
import { persistentAtom } from "@nanostores/persistent";
import * as turf from "@turf/turf";
import { atom } from "nanostores";
import { toast } from "react-toastify";

import { locale, t } from "@/i18n";
import {
    additionalMapGeoLocations,
    displayHidingZonesOptions,
    followMe,
    hiderMode,
    hidingRadius,
    hidingRadiusUnits,
    isLoading,
    leafletMapContext,
    mapGeoJSON,
    mapGeoLocation,
    polyGeoJSON,
    questionFinishedMapData,
    questions,
} from "@/lib/context";
import { setWakeLockWanted } from "@/lib/wake-lock";
import { hiderifyQuestion } from "@/maps";
import { getOverpassData } from "@/maps/api";
import { safeUnion } from "@/maps/geo-utils";
import { questionSchema, questionsSchema } from "@/maps/schema";

import {
    API,
    ApiError,
    gameConnection,
    gameSession,
    gameState,
    isHost,
    request,
    serverNow,
    setClockOffset,
} from "./game-core";
import { cleanCode } from "./game-groups";
import { resumeNotifications } from "./game-notifications";
import type {
    GameMap,
    GameSize,
    GameState,
    HidingZone,
    RoundResult,
    Session,
    TeamPosition,
} from "./game-types";
import { testMode } from "./test-mode";

// Alles wat andere bestanden uit "@/lib/game" halen, blijft hier beschikbaar.
export * from "./game-core";
export * from "./game-groups";
export * from "./game-notifications";
export * from "./game-photos";
export * from "./game-types";

/** Ronde loopt en ik zoek: ik mag vragen aanpassen. */
const canEditQuestions = (game: GameState | null) =>
    !!game &&
    game.status === "playing" &&
    game.role === "seeker" &&
    !!game.round &&
    game.round.endedAt === null;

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

/** Live posities van teamgenoten (als delen aan staat) en, voor het verstopteam, van de zoekers. */
export const teamPositions = atom<TeamPosition[]>([]);

/** Eigen positie naar de server, voor teamgenoten (niet vaker dan nodig). */
let lastSent: { lat: number; lng: number; at: number } | null = null;
const sharePosition = ({ latitude, longitude }: Position) => {
    const game = gameState.get();
    const session = gameSession.get();
    if (!game || !session || game.status !== "playing") {
        return;
    }
    // Zoekers sturen hun positie ook zonder delen: de server bepaalt daarmee
    // de endgame (binnen het verstopgebied) en toont hem aan het verstopteam.
    const seeking =
        game.role === "seeker" &&
        !!game.round &&
        game.round.endedAt === null &&
        serverNow.get() >= game.round.hidingEndsAt;
    if (!game.options?.shareLocations && !seeking) return;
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

/** Thermometers waarvan de zoeker al gemeld is dat de afstand gelopen is. */
const thermometerNotified = new Set<number>();

/**
 * Thermometer: heeft de zoeker de gekozen afstand sinds de start gelopen, dan
 * komt er één melding. Het eindpunt legt de zoeker zelf vast met de knop.
 * Draait op elke GPS-fix, ook als de zijbalk dicht is.
 */
const notifyThermometerDistance = ({ latitude, longitude }: Position) => {
    const game = gameState.get();
    const round = game?.round;
    if (
        !game ||
        !round ||
        game.status !== "playing" ||
        game.role !== "seeker" ||
        round.endedAt !== null ||
        // De meldingen staan er pas een moment na het laden.
        performance.now() < 3000
    ) {
        return;
    }
    for (const question of questions.get() as any[]) {
        const data = question.data;
        if (
            question.id !== "thermometer" ||
            !data.startedAt ||
            !data.travelKm ||
            thermometerNotified.has(question.key) ||
            round.asked.some((a) => a.key === question.key)
        ) {
            continue;
        }
        const km = turf.distance(
            [data.lngA, data.latA],
            [longitude, latitude],
            { units: "kilometers" },
        );
        if (km < data.travelKm) continue;
        thermometerNotified.add(question.key);
        toast.success(
            t(
                "You have travelled the distance of the thermometer. You can ask now.",
            ),
            { autoClose: false },
        );
        navigator.vibrate?.(200);
    }
};

// Ook zonder nieuwe GPS-fix controleren (de spelstand komt soms na de eerste fix).
if (typeof window !== "undefined") {
    setInterval(() => {
        if (livePosition) notifyThermometerDistance(livePosition);
    }, 5000);
}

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
            notifyThermometerDistance(livePosition);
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

/**
 * Waar een nieuwe vraag begint: je huidige locatie (in de testmodus de
 * nagebootste), anders het midden van de kaart. Alleen de thermometer houdt
 * zijn eigen start/eind-werkwijze.
 */
export const questionStart = async (): Promise<{
    lat: number;
    lng: number;
} | null> => {
    const position = await currentPosition();
    if (position) return { lat: position.latitude, lng: position.longitude };
    const center = leafletMapContext.get()?.getCenter();
    if (!center) return null;
    toast.info(
        t("No location yet: the question starts in the middle of the map."),
        { toastId: "question-start-fallback" },
    );
    return { lat: center.lat, lng: center.lng };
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

// ---------- Dichtstbijzijnde halte vooraf bepalen ----------
// Het zoeken naar haltes kan lang duren (grote speelgebieden, trage Overpass).
// Staat de verstopper tijdens de verstoptijd meer dan 2 minuten stil, dan
// zoeken we de haltes alvast, zodat vastzetten daarna meteen kan.

import { hasMoved, MAX_PREFETCH_TRIES, PREFETCH_RETRY_MS } from "@/lib/still";

const PREFETCH_STILL_MS = 2 * 60_000;
/** Een voorraad haltes geldt voor posities tot zo ver van waar hij gezocht is. */
const PREFETCH_REUSE_M = 50;
const PREFETCH_MAX_AGE_MS = 20 * 60_000;

type StopsCache = {
    code: string;
    filters: string;
    lat: number;
    lng: number;
    at: number;
    data: any;
};
let stopsCache: StopsCache | null = null;

const hiderAccuracy = () => livePosition?.accuracy ?? null;

const hiderPosition = () =>
    livePosition ??
    (hiderMode.get() !== false
        ? (hiderMode.get() as { latitude: number; longitude: number })
        : null);

const stopFiltersOf = (game: GameState) =>
    game.options?.stopFilters?.length
        ? game.options.stopFilters
        : ["[railway=station]"];

/** Haltes rond een plek (ruim zoeken; de dichtstbijzijnde telt), eventueel uit de voorraad. */
const fetchStops = async (
    game: GameState,
    here: { latitude: number; longitude: number },
    visible: boolean,
) => {
    const filters = stopFiltersOf(game);
    const key = JSON.stringify(filters);
    const cached = stopsCache;
    if (
        cached &&
        cached.code === game.code &&
        cached.filters === key &&
        Date.now() - cached.at < PREFETCH_MAX_AGE_MS &&
        turf.distance(
            [cached.lng, cached.lat],
            [here.longitude, here.latitude],
            { units: "meters" },
        ) <= PREFETCH_REUSE_M
    ) {
        return cached.data;
    }
    const zone = game.rules?.hidingZone;
    const zoneMeters = zone
        ? turf.convertLength(zone.radius, zone.unit, "meters")
        : 1000;
    const around = Math.max(1500, zoneMeters * 3);
    const query = `[out:json][timeout:25];(${filters
        .map(
            (f) =>
                `nwr${f}(around:${Math.round(around)},${here.latitude},${here.longitude});`,
        )
        .join("")});out center;`;
    const data: any = await getOverpassData(
        query,
        visible ? t("Finding the nearest stop...") : undefined,
    );
    // Een lege uitkomst is vaak een haperende server: niet bewaren.
    if (data?.elements?.length) {
        stopsCache = {
            code: game.code,
            filters: key,
            lat: here.latitude,
            lng: here.longitude,
            at: Date.now(),
            data,
        };
    }
    return data;
};

let still: {
    lat: number;
    lng: number;
    accuracy: number | null;
    since: number;
    /** Aantal pogingen en wanneer de laatste was (een lege uitkomst proberen we opnieuw). */
    tries: number;
    lastTryAt: number;
    done: boolean;
} | null = null;
let prefetching = false;

/** Elke paar seconden: staat de verstopper stil tijdens het verstoppen, zoek dan alvast haltes. */
const maybePrefetchStops = () => {
    const game = gameState.get();
    const round = game?.round;
    if (
        !game ||
        !round ||
        game.role !== "hider" ||
        game.status !== "playing" ||
        round.endedAt !== null ||
        round.hiderStop ||
        locking
    ) {
        still = null;
        return;
    }
    const here = hiderPosition();
    if (!here) return;
    const moved = still
        ? turf.distance(
              [still.lng, still.lat],
              [here.longitude, here.latitude],
              { units: "meters" },
          )
        : Infinity;
    const accuracy = hiderAccuracy();
    if (!still || hasMoved(moved, accuracy, still.accuracy)) {
        still = {
            lat: here.latitude,
            lng: here.longitude,
            accuracy,
            since: Date.now(),
            tries: 0,
            lastTryAt: 0,
            done: false,
        };
        return;
    }
    if (still.done || prefetching) return;
    const now = Date.now();
    if (now - still.since < PREFETCH_STILL_MS) return;
    if (still.tries > 0 && now - still.lastTryAt < PREFETCH_RETRY_MS) return;
    // Lege uitkomst (haperende Overpass) proberen we een paar keer opnieuw;
    // lukt het niet, dan zoekt het vastzetten zelf.
    still.tries++;
    still.lastTryAt = now;
    const anchor = still;
    prefetching = true;
    fetchStops(game, here, false)
        .then((data) => {
            if (data?.elements?.length || anchor.tries >= MAX_PREFETCH_TRIES) {
                anchor.done = true;
            }
        })
        .catch(() => {
            if (anchor.tries >= MAX_PREFETCH_TRIES) anchor.done = true;
        })
        .finally(() => {
            prefetching = false;
        });
};
if (typeof window !== "undefined") setInterval(maybePrefetchStops, 5000);

let locking = false;
let lockAttempts = 0;
/** Wanneer vastzetten voor het laatst geweigerd werd (niet elke 3 s opnieuw). */
let lockRefusedAt = 0;
const LOCK_RETRY_MS = 15_000;

/**
 * Het uitgesloten gebied volgens de antwoorden, of null als dat niet
 * betrouwbaar is: kaart nog aan het rekenen, nog niet berekend voor dit
 * speelgebied (bijv. heel Nederland), of de verstopper zelf zit er middenin.
 * Dan sluiten we geen haltes uit: liever een halte te veel dan niet kunnen
 * vastzetten.
 */
const possibleArea = (here: { latitude: number; longitude: number }) => {
    const eliminated: any = questionFinishedMapData.get();
    if (isLoading.get() || !eliminated?.features?.length) return null;
    try {
        const area = safeUnion(turf.simplify(eliminated, { tolerance: 0.001 }));
        if (turf.booleanPointInPolygon([here.longitude, here.latitude], area)) {
            return null;
        }
        return area;
    } catch {
        return null;
    }
};

/** Een halte kan nog als zijn cirkel niet helemaal in het uitgesloten gebied valt. */
const stopStillPossible = (
    stop: { lat: number; lng: number },
    eliminated: any,
    radiusM: number,
) => {
    if (!eliminated) return true;
    try {
        const circle = turf.circle([stop.lng, stop.lat], radiusM, {
            steps: 32,
            units: "meters",
        });
        return !turf.booleanWithin(circle, eliminated);
    } catch {
        return true;
    }
};
const MAX_LOCK_ATTEMPTS = 5;

type LockableStop =
    | {
          kind: "ok";
          stop: NonNullable<HiderLock["stop"]>;
          here: { latitude: number; longitude: number };
      }
    | { kind: "empty" }
    | { kind: "refused" };

/**
 * Zoekt de dichtstbijzijnde halte waar de verstopper kan verstoppen (binnen
 * het verstopgebied en nog mogelijk volgens de antwoorden). Toont zelf een
 * melding als dat niet lukt.
 */
const findLockableStop = async (game: GameState): Promise<LockableStop> => {
    const here = hiderPosition();
    if (!here) {
        toast.warn(t("No location: cannot lock you at a stop yet."));
        return { kind: "refused" };
    }
    const zone = game.rules?.hidingZone;
    const zoneMeters = zone
        ? turf.convertLength(zone.radius, zone.unit, "meters")
        : 1000;
    const data: any = await fetchStops(game, here, true);
    // Alleen haltes binnen het verstopgebied (straal rond de halte) die
    // nog kunnen: niet uitgesloten door de antwoorden tot nu toe.
    const possible = possibleArea(here);
    let nearest: HiderLock["stop"] = null;
    let best: HiderLock["stop"] = null;
    let ruledOut = 0;
    for (const element of data?.elements ?? []) {
        const lat = element.lat ?? element.center?.lat;
        const lng = element.lon ?? element.center?.lon;
        if (typeof lat !== "number" || typeof lng !== "number") continue;
        const distanceM = turf.distance(
            [here.longitude, here.latitude],
            [lng, lat],
            { units: "meters" },
        );
        const stop = {
            lat,
            lng,
            name: element.tags?.name ?? t("Unnamed stop"),
            distanceM,
        };
        if (!nearest || distanceM < nearest.distanceM) nearest = stop;
        if (zone && distanceM > zoneMeters) continue;
        if (!stopStillPossible(stop, possible, zoneMeters)) {
            ruledOut++;
            continue;
        }
        if (!best || distanceM < best.distanceM) best = stop;
    }
    if (!nearest) return { kind: "empty" };
    if (!best) {
        // Niet vastzetten: eerst naar een geldige zone lopen.
        toast.warn(
            ruledOut
                ? t(
                      "No valid hiding zone here: the stops near you are ruled out by the answers. Move to a stop that is still possible.",
                  )
                : t(
                      "You are {distance} m from the nearest stop, outside its hiding zone of {radius} m. Move within the radius of a stop to lock.",
                      {
                          distance: Math.round(nearest.distanceM),
                          radius: Math.round(zoneMeters),
                      },
                  ),
            { toastId: "lock-refused" },
        );
        return { kind: "refused" };
    }
    return { kind: "ok", stop: best, here };
};

/**
 * De halte voor een time trap: de dichtstbijzijnde geldige halte bij de
 * verstopper. Null (met melding) als er geen is.
 */
export const stopForTimeTrap = async () => {
    const game = gameState.get();
    if (!game) return null;
    const found = await findLockableStop(game);
    if (found.kind === "empty") {
        toast.warn(t("No stop found nearby: you cannot lock yet."));
    }
    return found.kind === "ok"
        ? {
              lat: found.stop.lat,
              lng: found.stop.lng,
              name: found.stop.name,
              from: {
                  lat: found.here.latitude,
                  lng: found.here.longitude,
              },
          }
        : null;
};

/** Zoekt de dichtstbijzijnde halte en zet de verstopper daar vast. */
export const lockAtNearestStop = async () => {
    const game = gameState.get();
    const round = game?.round;
    if (!game || !round || locking) return;
    locking = true;
    try {
        const found = await findLockableStop(game);
        if (found.kind === "empty") {
            if (++lockAttempts < MAX_LOCK_ATTEMPTS) {
                // Lege uitkomst is vaak een haperende Overpass-server: straks
                // opnieuw proberen (maybeLock).
                return;
            }
            toast.warn(t("No stop found nearby: you cannot lock yet."), {
                toastId: "lock-refused",
            });
            lockRefusedAt = Date.now();
            return;
        }
        if (found.kind === "refused") {
            lockRefusedAt = Date.now();
            return;
        }
        const { stop: best, here } = found;
        lockAttempts = 0;
        // Een andere telefoon van het team kan al vastgezet hebben tijdens het zoeken.
        if (gameState.get()?.round?.hiderStop) return;
        // De server bewaart de plek; syncHiderStop zet hem daarna lokaal vast.
        const sent = await sendAction({
            type: "set-hider-stop",
            lat: best.lat,
            lng: best.lng,
            name: best.name,
            from: { lat: here.latitude, lng: here.longitude },
        });
        if (sent !== true) {
            lockRefusedAt = Date.now();
            return;
        }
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
    if (Date.now() - lockRefusedAt < LOCK_RETRY_MS) return;
    // Losgemaakt door een move-kaart: de verstopper zet zelf opnieuw vast.
    if (sameRound) return;
    lockAtNearestStop();
};
if (typeof window !== "undefined") setInterval(maybeLock, 3000);

/**
 * "Verstoppen volgens de dienstregeling": de server rekent vanaf de startplek
 * van het verstopteam uit welke haltes te halen zijn. Een verstopper-telefoon
 * geeft die plek één keer door, vroeg in de verstoptijd.
 */
let startSending = false;
const maybeSendHiderStart = async () => {
    const game = gameState.get();
    const round = game?.round;
    if (
        startSending ||
        !game ||
        !round ||
        game.role !== "hider" ||
        game.status !== "playing" ||
        !game.options?.hidingReach ||
        round.hiderStart ||
        round.endedAt !== null ||
        serverNow.get() >= round.hidingEndsAt
    ) {
        return;
    }
    const here = hiderPosition();
    if (!here) return;
    startSending = true;
    try {
        await sendAction({
            type: "set-hider-start",
            lat: here.latitude,
            lng: here.longitude,
        });
    } finally {
        startSending = false;
    }
};
if (typeof window !== "undefined") setInterval(maybeSendHiderStart, 5000);

type ReachableStop = {
    name: string;
    lat: number;
    lng: number;
    minutes: number;
};
/** Haltes die de verstopper volgens de dienstregeling kan halen (van de server). */
export const reachableStops = atom<{
    key: string;
    stops: ReachableStop[];
} | null>(null);
let reachLoading = false;

/** Haalt de bereikbare haltes op; opnieuw na een nieuwe ronde of een move-kaart. */
export const refreshReachable = async () => {
    const game = gameState.get();
    const round = game?.round;
    const session = gameSession.get();
    if (
        reachLoading ||
        !session ||
        !game ||
        !round ||
        game.role !== "hider" ||
        !game.options?.hidingReach ||
        !round.hiderStart ||
        round.endedAt !== null
    ) {
        if (reachableStops.get() && !game?.options?.hidingReach)
            reachableStops.set(null);
        return;
    }
    const key = `${game.code}:${round.number}:${round.hiderStop ? "stop" : "free"}`;
    if (reachableStops.get()?.key === key) return;
    reachLoading = true;
    try {
        const data = await request(
            `/games/${session.code}/reachable`,
            undefined,
            session.token,
        );
        reachableStops.set({ key, stops: data.on ? data.stops : [] });
    } catch {
        // volgende keer opnieuw
    } finally {
        reachLoading = false;
    }
};
if (typeof window !== "undefined") setInterval(refreshReachable, 7000);

/**
 * Mag de verstopper (in de testmodus met een gesimuleerde locatie) zich hier
 * bevinden? Alleen bij "verstoppen volgens de dienstregeling": binnen de
 * straal van een halte die te halen is. Zonder regel of zonder gegevens: ja.
 */
export const canBeAt = (lat: number, lng: number) => {
    const game = gameState.get();
    const reach = reachableStops.get();
    if (
        !game?.options?.hidingReach ||
        game.role !== "hider" ||
        !game.round ||
        game.round.endedAt !== null ||
        !game.round.hiderStart ||
        !reach
    )
        return true;
    return reach.stops.some(
        (s) =>
            turf.distance([lng, lat], [s.lng, s.lat], { units: "meters" }) <=
            150,
    );
};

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
    setWakeLockWanted(playing);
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
        // Zoekers krijgen alleen curses die ingaan (bij een opdracht of
        // dobbelsteen pas na het bewijs); de rest van de kaarten is geheim.
        // Het verstopteam kent de speelregel al en negeert de betaalregel.
        if (
            entry.kind === "randomize" &&
            game.role === "seeker" &&
            (game.questions as any[]).some(
                (q) => q?.key === entry.questionKey && q.id === "thermometer",
            )
        ) {
            // Thermometer: de zoekers beginnen opnieuw met een andere afstand.
            toast.warn(
                game.options?.thermometerKeepStart
                    ? t(
                          "The hiders randomized your thermometer: keep your start point and travel the new distance.",
                      )
                    : t(
                          "The hiders randomized your thermometer: start again from a new start point with the new distance.",
                      ),
                { autoClose: false },
            );
        }
        const hider = game.role === "hider";
        const shown = hider
            ? entry.kind === "play"
            : entry.kind === "play" ||
              entry.kind === "curse-paid" ||
              entry.kind === "curse-no-effect";
        if (!shown || !entry.played || entry.by === me) continue;
        const who =
            game.players.find((p) => p.id === entry.by)?.name ?? "The hiders";
        const text =
            entry.kind === "curse-no-effect"
                ? `"${entry.played.title}" has no effect`
                : `${who} played "${entry.played.title}"`;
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
        setClockOffset(game.serverNow);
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
            setClockOffset(message.serverNow);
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

/** Rondes waarvoor deze telefoon al feedback stuurde (geen vraag meer). */
const feedbackKey = (code: string, round: number) =>
    `feedback:${code}:${round}`;
export const feedbackSent = (code: string, round: number) =>
    localStorage.getItem(feedbackKey(code, round)) !== null;

/**
 * Stuurt feedback aan de beheerder: over een afgelopen ronde, of (zonder
 * ronde) losse feedback.
 */
export const sendFeedback = async (feedback: {
    round: number | null;
    rating: number | null;
    text: string;
}): Promise<boolean> => {
    const session = gameSession.get();
    if (!session) return false;
    try {
        await request(
            `/games/${session.code}/feedback`,
            feedback,
            session.token,
        );
        if (feedback.round !== null) {
            localStorage.setItem(
                feedbackKey(session.code, feedback.round),
                "1",
            );
        }
        return true;
    } catch (error: any) {
        toast.error(
            error instanceof ApiError
                ? error.message
                : "No connection: this was not sent. Try again when you are back online.",
            { toastId: "game-feedback" },
        );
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

/** Stuurt het bewijs (foto of video) bij de casting cost van een curse. */
export const uploadCurseProof = async (
    curseId: string,
    proof: Blob,
    roll?: number,
    /** Zoekers: bewijs dat de opdracht van de curse klaar is. */
    claim = false,
): Promise<boolean> => {
    const session = gameSession.get();
    if (!session) return false;
    try {
        const res = await fetch(
            `${API}/games/${session.code}/photos?curse=${encodeURIComponent(curseId)}${
                roll === undefined ? "" : `&roll=${roll}`
            }${claim ? "&claim=1" : ""}`,
            {
                method: "POST",
                headers: {
                    "Content-Type": proof.type,
                    "Accept-Language": locale,
                    Authorization: `Bearer ${session.token}`,
                },
                body: proof,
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
    sizes?: {
        size: GameSize;
        hidingMinutes: number;
        hidingZone?: HidingZone | null;
    }[];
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
    // In de testmodus nodig je anderen ook in de testmodus uit.
    if (testMode.get()) url.searchParams.set("mode", "test");
    return url.toString();
};
