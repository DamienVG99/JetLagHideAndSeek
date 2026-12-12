// Eigen kaartbestand (PMTiles) uit het volume serveren, met Range-verzoeken.
//
// Het bestand `map.pmtiles` in de datamap bevat de OpenStreetMap-kaart van
// alleen het speelgebied (zie DOCKHAND.md voor het maken). De app leest er
// stukjes uit of downloadt het geheel om offline te gebruiken. Het bestand is
// publieke kaartdata, dus zonder inlog.
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";

export const TILES_FILE = "map.pmtiles";

/** Parseert `bytes=a-b`, `bytes=a-` of `bytes=-n`; null = ongeldig. */
export const parseRange = (header: string, size: number) => {
    const m = header.match(/^bytes=(\d*)-(\d*)$/);
    if (!m || (m[1] === "" && m[2] === "")) return null;
    let start: number;
    let end: number;
    if (m[1] === "") {
        const n = Number(m[2]);
        start = Math.max(0, size - n);
        end = size - 1;
    } else {
        start = Number(m[1]);
        end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1);
    }
    if (start >= size || start > end) return null;
    return { start, end };
};

export const serveTiles = async (
    dataDir: string,
    req: IncomingMessage,
    res: ServerResponse,
) => {
    const file = join(dataDir, TILES_FILE);
    const info = await stat(file).catch(() => null);
    if (!info?.isFile()) {
        res.writeHead(404, { "Content-Type": "application/json" });
        return res.end(
            JSON.stringify({
                error: "Er is geen eigen kaartbestand geplaatst",
            }),
        );
    }
    const headers = {
        "Content-Type": "application/octet-stream",
        "Accept-Ranges": "bytes",
        // Nieuw bestand = andere ETag, zodat de app weet dat er een update is.
        ETag: `"${info.size}-${Math.floor(info.mtimeMs)}"`,
        "Cache-Control": "no-cache",
    };
    const rangeHeader = req.headers.range;
    if (rangeHeader) {
        const range = parseRange(rangeHeader, info.size);
        if (!range) {
            res.writeHead(416, {
                ...headers,
                "Content-Range": `bytes */${info.size}`,
            });
            return res.end();
        }
        res.writeHead(206, {
            ...headers,
            "Content-Range": `bytes ${range.start}-${range.end}/${info.size}`,
            "Content-Length": range.end - range.start + 1,
        });
        if (req.method === "HEAD") return res.end();
        return createReadStream(file, range).pipe(res);
    }
    res.writeHead(200, { ...headers, "Content-Length": info.size });
    if (req.method === "HEAD") return res.end();
    createReadStream(file).pipe(res);
};
