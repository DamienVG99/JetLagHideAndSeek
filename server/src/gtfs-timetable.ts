// Compacte dienstregeling voor de reisplanner, per dagsoort in één bestand.
//
// Ritten met dezelfde haltevolgorde delen een "patroon", ritten met ook
// dezelfde rijtijden delen een "profiel" (tijden vanaf de eerste halte). Een
// rit is dan nog maar: profiel + starttijd + lijn. Dat maakt een heel land
// tot tientallen MB (gzip) in plaats van honderden.
import { gunzipSync, gzipSync } from "node:zlib";

const MAGIC = 0x4a4c5231; // "JLR1"

/** Halte in een patroon: index in de haltetabel, met 2 vlagbits. */
export const NO_BOARD = 1;
export const NO_ALIGHT = 2;

export type RouteStop = {
    stop: number;
    arr: number; // minuten sinds middernacht van de dienstdag
    dep: number;
    noBoard: boolean;
    noAlight: boolean;
};

export class TimetableBuilder {
    private patternIndex = new Map<string, number>();
    private patterns: number[][] = [];
    private profileIndex = new Map<string, number>();
    private profilePattern: number[] = [];
    private profileDeltas: number[][] = [];
    private tripProfile: number[] = [];
    private tripStart: number[] = [];
    private tripLine: number[] = [];
    /** Vorm (shapes.txt) per patroon: de eerste rit die er een heeft; -1 = geen. */
    private patternShape: number[] = [];
    /** trip_id per rit, in dezelfde volgorde als de ritten in het bestand. */
    private tripIds: string[] = [];

    get trips() {
        return this.tripProfile.length;
    }

    /** Per patroon de vorm en de haltes (zonder vlagbits), in de volgorde van het bestand. */
    patternShapes() {
        return this.patterns.map((coded, i) => ({
            shape: this.patternShape[i],
            stops: coded.map((c) => c >> 2),
        }));
    }

    add(stops: RouteStop[], line: number, shape = -1, tripId = "") {
        if (stops.length < 2) return;
        const coded = stops.map(
            (s) =>
                s.stop * 4 +
                (s.noBoard ? NO_BOARD : 0) +
                (s.noAlight ? NO_ALIGHT : 0),
        );
        const patternKey = coded.join(",");
        let pattern = this.patternIndex.get(patternKey);
        if (pattern === undefined) {
            pattern = this.patterns.length;
            this.patternIndex.set(patternKey, pattern);
            this.patterns.push(coded);
            this.patternShape.push(-1);
        }
        if (shape >= 0 && this.patternShape[pattern] < 0)
            this.patternShape[pattern] = shape;
        const base = stops[0].arr;
        const deltas: number[] = [];
        for (const s of stops) deltas.push(s.arr - base, s.dep - base);
        const profileKey = `${pattern}|${deltas.join(",")}`;
        let profile = this.profileIndex.get(profileKey);
        if (profile === undefined) {
            profile = this.profilePattern.length;
            this.profileIndex.set(profileKey, profile);
            this.profilePattern.push(pattern);
            this.profileDeltas.push(deltas);
        }
        this.tripProfile.push(profile);
        this.tripStart.push(base);
        this.tripLine.push(line);
        this.tripIds.push(tripId);
    }

    /** trip_id's (voor het koppelen van live voertuigen); null als er geen zijn. */
    serializeTripIds(): Buffer | null {
        if (!this.tripIds.some(Boolean)) return null;
        return gzipSync(this.tripIds.join("\n"), { level: 6 });
    }

    /** Gzip-bestand met alles; leeg als er geen ritten zijn. */
    serialize(): Buffer | null {
        if (!this.trips) return null;
        const patOffsets = new Uint32Array(this.patterns.length + 1);
        this.patterns.forEach(
            (p, i) => (patOffsets[i + 1] = patOffsets[i] + p.length),
        );
        const patStops = new Uint32Array(patOffsets[this.patterns.length]);
        this.patterns.forEach((p, i) => patStops.set(p, patOffsets[i]));
        const profOffsets = new Uint32Array(this.profileDeltas.length + 1);
        this.profileDeltas.forEach(
            (d, i) => (profOffsets[i + 1] = profOffsets[i] + d.length),
        );
        const profDeltas = new Uint16Array(
            profOffsets[this.profileDeltas.length],
        );
        this.profileDeltas.forEach((d, i) => profDeltas.set(d, profOffsets[i]));
        const arrays = [
            patOffsets,
            patStops,
            Uint32Array.from(this.profilePattern),
            profOffsets,
            profDeltas,
            Uint32Array.from(this.tripProfile),
            Uint16Array.from(this.tripStart),
            Uint32Array.from(this.tripLine),
        ];
        const header = new Uint32Array([
            MAGIC,
            this.patterns.length,
            patStops.length,
            this.profileDeltas.length,
            profDeltas.length,
            this.tripProfile.length,
        ]);
        const parts: Buffer[] = [Buffer.from(header.buffer)];
        for (const a of arrays) {
            const b = Buffer.from(a.buffer, a.byteOffset, a.byteLength);
            // Elke sectie op een veelvoud van 4 bytes, zodat hij zo te lezen is.
            parts.push(b, Buffer.alloc((4 - (b.length % 4)) % 4));
        }
        return gzipSync(Buffer.concat(parts), { level: 6 });
    }
}

export type RawTimetable = {
    patOffsets: Uint32Array;
    patStops: Uint32Array;
    profPattern: Uint32Array;
    profOffsets: Uint32Array;
    profDeltas: Uint16Array;
    tripProfile: Uint32Array;
    tripStart: Uint16Array;
    tripLine: Uint32Array;
};

export const parseTimetable = (gz: Buffer): RawTimetable => {
    const data = gunzipSync(gz);
    // Kopie op een uitgelijnd buffer, zodat de views altijd kunnen.
    const buf = data.buffer.slice(
        data.byteOffset,
        data.byteOffset + data.byteLength,
    ) as ArrayBuffer;
    const header = new Uint32Array(buf, 0, 6);
    if (header[0] !== MAGIC) throw new Error("Onbekend dienstregelingbestand");
    const [, nPat, nPatStops, nProf, nProfDeltas, nTrips] = header;
    let pos = 24;
    const take = <T extends Uint16Array | Uint32Array>(
        Type: new (b: ArrayBuffer, o: number, n: number) => T,
        count: number,
        size: number,
    ): T => {
        const out = new Type(buf, pos, count);
        pos += Math.ceil((count * size) / 4) * 4;
        return out;
    };
    return {
        patOffsets: take(Uint32Array, nPat + 1, 4),
        patStops: take(Uint32Array, nPatStops, 4),
        profPattern: take(Uint32Array, nProf, 4),
        profOffsets: take(Uint32Array, nProf + 1, 4),
        profDeltas: take(Uint16Array, nProfDeltas, 2),
        tripProfile: take(Uint32Array, nTrips, 4),
        tripStart: take(Uint16Array, nTrips, 2),
        tripLine: take(Uint32Array, nTrips, 4),
    };
};

/** trip_id naar ritnummer, uit het bestand van `serializeTripIds`. */
export const parseTripIds = (gz: Buffer): Map<string, number> => {
    const map = new Map<string, number>();
    gunzipSync(gz)
        .toString("utf8")
        .split("\n")
        .forEach((id, i) => {
            if (id) map.set(id, i);
        });
    return map;
};
