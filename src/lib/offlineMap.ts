// Eigen kaart (PMTiles) van de spelserver, offline te gebruiken.
//
// Waarom niet de CARTO/OSM-tegels vooraf downloaden: het gebruiksbeleid van
// tile.openstreetmap.org verbiedt bulk-downloaden uitdrukkelijk, en de gratis
// CARTO-tegels zijn voor weergave in de browser bedoeld. Daarom serveert de
// spelserver één PMTiles-bestand (OpenStreetMap-data van alleen het
// speelgebied, zie DOCKHAND.md). De app downloadt dat bestand in één keer naar
// de Cache Storage van de browser en leest er daarna lokaal uit.
import { PMTiles, type RangeResponse, type Source } from "pmtiles";

export const OFFLINE_MAP_URL = `${import.meta.env.BASE_URL.replace(/\/$/, "")}/api/tiles/map.pmtiles`;
const CACHE_NAME = "map-pmtiles";

/** Leest bytes uit een lokaal Blob (het gedownloade bestand). */
export class BlobSource implements Source {
    constructor(
        private blob: Blob,
        private key: string,
    ) {}

    getKey() {
        return this.key;
    }

    async getBytes(offset: number, length: number): Promise<RangeResponse> {
        return {
            data: await this.blob.slice(offset, offset + length).arrayBuffer(),
        };
    }
}

const cacheAvailable = () => typeof caches !== "undefined";

/** Staat het kaartbestand op de server? (HEAD, geeft de grootte terug.) */
export const serverMapSize = async (): Promise<number | null> => {
    try {
        const res = await fetch(OFFLINE_MAP_URL, { method: "HEAD" });
        if (!res.ok) return null;
        return Number(res.headers.get("content-length")) || 0;
    } catch {
        return null;
    }
};

/** Grootte van het offline bewaarde bestand, of null als het niet bewaard is. */
export const offlineMapSize = async (): Promise<number | null> => {
    if (!cacheAvailable()) return null;
    const hit = await (await caches.open(CACHE_NAME)).match(OFFLINE_MAP_URL);
    if (!hit) return null;
    return (await hit.blob()).size;
};

export const removeOfflineMap = async () => {
    if (cacheAvailable()) await caches.delete(CACHE_NAME);
};

/**
 * Download het hele kaartbestand en bewaar het offline. `onProgress` krijgt
 * een getal 0–1 (of null als de grootte onbekend is).
 */
export const downloadOfflineMap = async (
    onProgress: (fraction: number | null) => void,
) => {
    if (!cacheAvailable()) {
        throw new Error("Deze browser kan geen bestanden offline bewaren");
    }
    const res = await fetch(OFFLINE_MAP_URL);
    if (!res.ok || !res.body) {
        throw new Error("De server heeft geen eigen kaartbestand");
    }
    const total = Number(res.headers.get("content-length")) || 0;
    const reader = res.body.getReader();
    const chunks: BlobPart[] = [];
    let received = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        received += value.length;
        onProgress(total ? received / total : null);
    }
    const blob = new Blob(chunks, { type: "application/octet-stream" });
    await (
        await caches.open(CACHE_NAME)
    ).put(OFFLINE_MAP_URL, new Response(blob));
    return blob.size;
};

/**
 * De kaartbron voor de kaartlaag: het offline bewaarde bestand als dat er is,
 * anders het bestand op de server (met Range-verzoeken, alleen online).
 */
export const openOfflineMap = async (): Promise<PMTiles> => {
    if (cacheAvailable()) {
        const hit = await (
            await caches.open(CACHE_NAME)
        ).match(OFFLINE_MAP_URL);
        if (hit) {
            return new PMTiles(
                new BlobSource(await hit.blob(), OFFLINE_MAP_URL),
            );
        }
    }
    return new PMTiles(OFFLINE_MAP_URL);
};

export const formatMegabytes = (bytes: number) =>
    `${Math.max(1, Math.round(bytes / 1_000_000))} MB`;
