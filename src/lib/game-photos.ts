// Foto's ophalen (met het token van de speler).
import { API, gameSession } from "./game-core";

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
