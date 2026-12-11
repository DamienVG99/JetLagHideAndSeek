// Verbinding met de spelserver (server/): lobby, teams en het live delen van
// speelgebied en vragen tussen telefoons. Zonder spel werkt de app zoals altijd.
import { persistentAtom } from "@nanostores/persistent";
import { atom, computed } from "nanostores";
import { toast } from "react-toastify";

import {
    additionalMapGeoLocations,
    mapGeoJSON,
    mapGeoLocation,
    polyGeoJSON,
    questions,
} from "@/lib/context";
import { questionsSchema } from "@/maps/schema";

export type GamePlayer = { id: string; name: string; teamId: string | null };
export type GameTeam = { id: string; name: string };
export type GameState = {
    code: string;
    version: number;
    status: "lobby" | "playing";
    hostId: string;
    players: GamePlayer[];
    teams: GameTeam[];
    hiderTeamId: string | null;
    map: GameMap | null;
    questions: unknown[];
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
): Promise<any> => {
    const res = await fetch(API + path, {
        method: body === undefined ? "GET" : "POST",
        headers: {
            "Content-Type": "application/json",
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
        if (questionsJson !== lastQuestions) {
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

const pushQuestions = debounce(() => {
    const game = gameState.get();
    if (!game || game.status !== "playing") return;
    const json = JSON.stringify(questions.get());
    if (json === lastQuestions) return;
    lastQuestions = json;
    sendAction({ type: "set-questions", questions: questions.get() });
}, 400);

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

// ---------- Live verbinding ----------

let socket: WebSocket | null = null;
let retry = 0;
let retryTimer: ReturnType<typeof setTimeout> | undefined;

const setState = (game: GameState) => {
    const previous = gameState.get();
    gameState.set(game);
    applyRemote(game);
    // De spelleider zet het speelgebied van zijn telefoon in het spel.
    if (!game.map && isHost.get() && previous?.map !== game.map) pushMap();
};

const connect = () => {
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
        gameConnection.set("connected");
    };
    ws.onmessage = (event) => {
        const message = JSON.parse(String(event.data));
        if (message.type === "state") setState(message.game);
    };
    ws.onclose = (event) => {
        if (socket !== ws) return;
        socket = null;
        gameConnection.set("offline");
        if (event.code === 4403) {
            toast.info("Je bent uit het spel verwijderd");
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

const start = (session: Session, game: GameState) => {
    gameSession.set(session);
    // Bij een nieuw spel geldt de stand van de server.
    lastQuestions = "";
    lastMap = "";
    setState(game);
    listenForLocalChanges();
    connect();
};

export const createGame = async (name: string) => {
    const { token, playerId, game } = await request("/games", { name });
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
    gameConnection.set("offline");
};

export const sendAction = async (action: Record<string, unknown>) => {
    const session = gameSession.get();
    if (!session) return;
    try {
        const { game } = await request(
            `/games/${session.code}/actions`,
            { action },
            session.token,
        );
        // De live verbinding stuurt het ook, maar zo is het direct zichtbaar.
        if (game.version >= (gameState.get()?.version ?? 0)) setState(game);
    } catch (error: any) {
        toast.error(error?.message ?? "Actie mislukt", {
            toastId: "game-action",
        });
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

export const shareLink = (code: string) => {
    const url = new URL(window.location.href);
    url.search = "";
    url.hash = "";
    url.searchParams.set("game", code);
    return url.toString();
};
