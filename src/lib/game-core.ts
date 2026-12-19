// Basis van de spelverbinding: sessie, spelstand, servertijd en REST-verzoeken.
// Testmodus vroeg laden: vervangt zo nodig de GPS voordat iemand die gebruikt.
import "@/lib/test-mode";

import { persistentAtom } from "@nanostores/persistent";
import { atom, computed } from "nanostores";

import { locale } from "@/i18n";

import type { GameState, Session } from "./game-types";

export const gameSession = persistentAtom<Session | null>("gameSession", null, {
    encode: JSON.stringify,
    decode: JSON.parse,
});
export const gameState = atom<GameState | null>(null);
export const gameConnection = atom<"offline" | "connecting" | "connected">(
    "offline",
);

/**
 * Sleutels van vragen die de verstoppers met een veto hebben geweigerd, als
 * tekst ("3,5"): een array zou bij elke spelupdate een nieuwe waarde zijn en
 * de kaart telkens opnieuw laten rekenen.
 */
export const vetoedQuestionKeys = computed(gameState, (game) =>
    (game?.round?.asked ?? [])
        .filter((q) => q.vetoed)
        .map((q) => q.key)
        .join(","),
);
/** Zonder de gevetode vragen: die tellen niet meer mee in de kaart. */
export const withoutVetoed = <T extends { key: number }>(items: T[]) => {
    const vetoed = vetoedQuestionKeys.get();
    if (!vetoed) return items;
    const keys = vetoed.split(",").map(Number);
    return items.filter((q) => !keys.includes(q.key));
};

export const me = computed([gameState, gameSession], (game, session) =>
    game && session
        ? game.players.find((p) => p.id === session.playerId)
        : null,
);
/** Verschil tussen de klok van de server en die van deze telefoon. */
let clockOffset = 0;
export const setClockOffset = (serverNow: number) => {
    clockOffset = serverNow - Date.now();
};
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

/**
 * Tijd dat de verstoptijd stilstaat door te late antwoorden (zelfde regel als
 * de server): van de deadline tot het antwoord, of tot `until`.
 */
export const pausedTime = (
    round: {
        hidingEndsAt: number;
        asked: { deadline: number; answeredAt: number | null }[];
        moves?: { at: number; endsAt: number }[];
    },
    rules: { lateAnswer?: { pauseHiderTime: boolean } } | null,
    until: number,
) => {
    const late =
        rules?.lateAnswer?.pauseHiderTime === false
            ? 0
            : round.asked.reduce((sum, q) => {
                  const from = Math.max(q.deadline, round.hidingEndsAt);
                  const to = Math.min(q.answeredAt ?? until, until);
                  return sum + Math.max(0, to - from);
              }, 0);
    // Tijdens een move-klok staat de verstoptijd ook stil.
    const moving = (round.moves ?? []).reduce(
        (sum, m) => sum + Math.max(0, Math.min(m.endsAt, until) - m.at),
        0,
    );
    return late + moving;
};

export const isHost = computed(
    [gameState, gameSession],
    (game, session) => !!game && !!session && game.hostId === session.playerId,
);

export const API = `${import.meta.env.BASE_URL.replace(/\/$/, "")}/api`;

export class ApiError extends Error {
    status: number;
    constructor(message: string, status: number) {
        super(message);
        this.status = status;
    }
}

export const request = async (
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

/** Beantwoorde weer-vragen met een momentopname: wat de kaart moet tekenen. */
export const weatherOnMap = (game: GameState | null) =>
    (game?.round?.asked ?? []).flatMap((q) => {
        const value = q.metric ? q.seekerValues?.[q.metric] : undefined;
        if (
            q.category !== "weather" ||
            !q.weather ||
            !q.weatherGrid ||
            value === undefined ||
            q.vetoed ||
            q.expired
        ) {
            return [];
        }
        return [
            {
                key: q.key,
                grid: q.weatherGrid,
                at: q.weatherAt,
                value,
                higher: q.weather === "higher",
            },
        ];
    });
