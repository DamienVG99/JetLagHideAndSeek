// Lijnvormen (shapes.txt): het echte spoor of de weg die een rit volgt, zodat
// gesimuleerde voertuigen niet in een rechte lijn tussen haltes rijden.
//
// Per patroon uit de dienstregeling bewaren we één vorm en per halte hoe ver
// (in meter) die langs de vorm ligt. Vormen worden vereenvoudigd (Douglas-
// Peucker) om het bestand klein te houden.
import { gunzipSync, gzipSync } from "node:zlib";

const MAGIC = 0x4a4c5331; // "JLS1"
const M_LAT = 110_540;
const M_LON = 111_320;

/** Punten als [lat, lon, lat, lon, ...]. */
export type Line = Float64Array;

/** Vereenvoudigt een lijn tot punten die hooguit `tolM` meter afwijken. */
export const simplify = (pts: Line, tolM: number): Line => {
    const n = pts.length / 2;
    if (n <= 2) return pts;
    const cos = Math.cos((pts[0] * Math.PI) / 180);
    const x = (i: number) => pts[2 * i + 1] * M_LON * cos;
    const y = (i: number) => pts[2 * i] * M_LAT;
    const keep = new Uint8Array(n);
    keep[0] = keep[n - 1] = 1;
    const stack: [number, number][] = [[0, n - 1]];
    while (stack.length) {
        const [a, b] = stack.pop()!;
        let far = -1;
        let farD = tolM;
        const ax = x(a);
        const ay = y(a);
        const dx = x(b) - ax;
        const dy = y(b) - ay;
        const len2 = dx * dx + dy * dy;
        for (let i = a + 1; i < b; i++) {
            let d: number;
            if (len2 === 0) d = Math.hypot(x(i) - ax, y(i) - ay);
            else {
                const t = Math.max(
                    0,
                    Math.min(1, ((x(i) - ax) * dx + (y(i) - ay) * dy) / len2),
                );
                d = Math.hypot(x(i) - (ax + t * dx), y(i) - (ay + t * dy));
            }
            if (d > farD) {
                farD = d;
                far = i;
            }
        }
        if (far >= 0) {
            keep[far] = 1;
            stack.push([a, far], [far, b]);
        }
    }
    const out: number[] = [];
    for (let i = 0; i < n; i++)
        if (keep[i]) out.push(pts[2 * i], pts[2 * i + 1]);
    return Float64Array.from(out);
};

/** Afstand (meter) vanaf het begin tot elk punt van de lijn. */
export const cumulative = (pts: ArrayLike<number>): Float64Array => {
    const n = pts.length / 2;
    const cum = new Float64Array(n);
    for (let i = 1; i < n; i++) {
        const cos = Math.cos(
            ((pts[2 * i] + pts[2 * i - 2]) / 2) * (Math.PI / 180),
        );
        cum[i] =
            cum[i - 1] +
            Math.hypot(
                (pts[2 * i] - pts[2 * i - 2]) * M_LAT,
                (pts[2 * i + 1] - pts[2 * i - 1]) * M_LON * cos,
            );
    }
    return cum;
};

/**
 * Waar ligt dit punt langs de lijn? Zoekt vanaf segment `fromSeg` (een rit
 * gaat niet terug) en geeft de afstand langs de lijn, het segment en hoe ver
 * het punt van de lijn af ligt.
 */
export const project = (
    pts: ArrayLike<number>,
    cum: Float64Array,
    lat: number,
    lon: number,
    fromSeg: number,
): { along: number; seg: number; off: number } => {
    const n = pts.length / 2;
    const cos = Math.cos((lat * Math.PI) / 180);
    let best = { along: 0, seg: fromSeg, off: Infinity };
    for (let i = fromSeg; i < n - 1; i++) {
        const ax = pts[2 * i + 1] * M_LON * cos;
        const ay = pts[2 * i] * M_LAT;
        const dx = pts[2 * i + 3] * M_LON * cos - ax;
        const dy = pts[2 * i + 2] * M_LAT - ay;
        const px = lon * M_LON * cos - ax;
        const py = lat * M_LAT - ay;
        const len2 = dx * dx + dy * dy;
        const t =
            len2 === 0
                ? 0
                : Math.max(0, Math.min(1, (px * dx + py * dy) / len2));
        const off = Math.hypot(px - t * dx, py - t * dy);
        if (off < best.off)
            best = { along: cum[i] + t * Math.sqrt(len2), seg: i, off };
    }
    return best;
};

/** Plek en richting (graden, 0 = noord) op afstand `d` langs de lijn. */
export const pointAt = (
    pts: ArrayLike<number>,
    cum: ArrayLike<number>,
    d: number,
): { lat: number; lon: number; bearing: number | null } => {
    const n = pts.length / 2;
    let lo = 0;
    let hi = n - 1;
    while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (cum[mid] <= d) lo = mid;
        else hi = mid;
    }
    const span = cum[hi] - cum[lo];
    const f = span > 0 ? Math.max(0, Math.min(1, (d - cum[lo]) / span)) : 0;
    const lat = pts[2 * lo] + (pts[2 * hi] - pts[2 * lo]) * f;
    const lon = pts[2 * lo + 1] + (pts[2 * hi + 1] - pts[2 * lo + 1]) * f;
    const cos = Math.cos((lat * Math.PI) / 180);
    const dy = pts[2 * hi] - pts[2 * lo];
    const dx = (pts[2 * hi + 1] - pts[2 * lo + 1]) * cos;
    return {
        lat,
        lon,
        bearing:
            dx === 0 && dy === 0
                ? null
                : Math.round(
                      ((Math.atan2(dx, dy) * 180) / Math.PI + 360) % 360,
                  ),
    };
};

/** Verder dan dit van de lijn af (meter) hoort een halte er niet bij. */
const MAX_OFF_M = 300;

/**
 * Per patroon (zelfde volgorde als de dienstregeling): welke vorm, en per halte
 * de afstand langs die vorm (NaN als de halte niet op de vorm past).
 */
export const buildShapeFile = (
    /** Per patroon: vorm-id of -1, en de haltes in volgorde. */
    patterns: { shape: number; stops: number[] }[],
    shapes: Map<number, Line>,
    coords: { lat: number; lon: number }[],
): Buffer | null => {
    const index = new Map<number, number>();
    const lines: Line[] = [];
    const cums: Float64Array[] = [];
    const patShape = new Int32Array(patterns.length).fill(-1);
    const along: number[] = [];
    patterns.forEach((p, k) => {
        const line = p.shape >= 0 ? shapes.get(p.shape) : undefined;
        let idx = -1;
        let cum: Float64Array | null = null;
        if (line && line.length >= 4) {
            idx = index.get(p.shape) ?? -1;
            if (idx < 0) {
                idx = lines.length;
                index.set(p.shape, idx);
                lines.push(line);
                cums.push(cumulative(line));
            }
            cum = cums[idx];
        }
        let seg = 0;
        let prev = 0;
        let matched = 0;
        const start = along.length;
        for (const s of p.stops) {
            if (!cum) {
                along.push(NaN);
                continue;
            }
            const r = project(
                lines[idx],
                cum,
                coords[s].lat,
                coords[s].lon,
                seg,
            );
            if (r.off > MAX_OFF_M) {
                along.push(NaN);
                continue;
            }
            seg = r.seg;
            prev = Math.max(prev, r.along);
            along.push(prev);
            matched++;
        }
        // Past er geen enkele halte op, dan is de vorm niet bruikbaar
        if (cum && matched >= 2) patShape[k] = idx;
        else for (let i = start; i < along.length; i++) along[i] = NaN;
    });
    if (!lines.length) return null;
    const offsets = new Uint32Array(lines.length + 1);
    lines.forEach((l, i) => (offsets[i + 1] = offsets[i] + l.length / 2));
    const pts = new Float32Array(offsets[lines.length] * 2);
    lines.forEach((l, i) => pts.set(l, offsets[i] * 2));
    const header = new Uint32Array([
        MAGIC,
        lines.length,
        offsets[lines.length],
        patterns.length,
        along.length,
    ]);
    const arrays = [offsets, pts, patShape, Float32Array.from(along)];
    return gzipSync(
        Buffer.concat([
            Buffer.from(header.buffer),
            ...arrays.map((a) =>
                Buffer.from(a.buffer, a.byteOffset, a.byteLength),
            ),
        ]),
        { level: 6 },
    );
};

export type ShapeData = {
    /** Eerste punt van elke vorm (index in `pts`/2). */
    offsets: Uint32Array;
    /** [lat, lon, ...] van alle vormen achter elkaar. */
    pts: Float32Array;
    /** Afstand langs de vorm tot elk punt, per vorm. */
    cum: Float32Array;
    patShape: Int32Array;
    /** Afstand langs de vorm per patroonhalte (zelfde volgorde als patStops). */
    along: Float32Array;
};

export const parseShapeFile = (gz: Buffer): ShapeData => {
    const data = gunzipSync(gz);
    const buf = data.buffer.slice(
        data.byteOffset,
        data.byteOffset + data.byteLength,
    ) as ArrayBuffer;
    const header = new Uint32Array(buf, 0, 5);
    if (header[0] !== MAGIC) throw new Error("Onbekend vormenbestand");
    const [, nShapes, nPts, nPat, nAlong] = header;
    let pos = 20;
    const offsets = new Uint32Array(buf, pos, nShapes + 1);
    pos += (nShapes + 1) * 4;
    const pts = new Float32Array(buf, pos, nPts * 2);
    pos += nPts * 8;
    const patShape = new Int32Array(buf, pos, nPat);
    pos += nPat * 4;
    const along = new Float32Array(buf, pos, nAlong);
    const cum = new Float32Array(nPts);
    for (let s = 0; s < nShapes; s++) {
        const part = pts.subarray(offsets[s] * 2, offsets[s + 1] * 2);
        cum.set(cumulative(part), offsets[s]);
    }
    return { offsets, pts, cum, patShape, along };
};
