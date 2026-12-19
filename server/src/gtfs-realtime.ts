// Live voertuigposities uit een GTFS-realtime-feed (protobuf, VehiclePositions).
// Zonder extra pakket: we lezen alleen de velden die we nodig hebben.
// Voor Nederland: https://gtfs.ovapi.nl/nl/vehiclePositions.pb (NDOV-loket).

export type LiveVehicle = {
    id: string;
    lat: number;
    lon: number;
    /** Graden, 0 = noord. */
    bearing: number | null;
    /** Seconden sinds 1970, zoals het voertuig het meldt. */
    timestamp: number | null;
    routeId: string | null;
    tripId: string | null;
    label: string | null;
};

class Reader {
    private buf: Uint8Array;
    pos: number;
    end: number;
    constructor(buf: Uint8Array, pos = 0, end = buf.length) {
        this.buf = buf;
        this.pos = pos;
        this.end = end;
    }
    get done() {
        return this.pos >= this.end;
    }
    varint(): number {
        let result = 0;
        let mul = 1;
        for (let i = 0; i < 10; i++) {
            if (this.pos >= this.end) throw new Error("Afgebroken protobuf");
            const b = this.buf[this.pos++];
            result += (b & 0x7f) * mul;
            if (!(b & 0x80)) return result;
            mul *= 128;
        }
        throw new Error("Ongeldige protobuf");
    }
    message(): Reader {
        const len = this.varint();
        if (this.pos + len > this.end) throw new Error("Afgebroken protobuf");
        const r = new Reader(this.buf, this.pos, this.pos + len);
        this.pos += len;
        return r;
    }
    string(): string {
        const r = this.message();
        return Buffer.from(this.buf.subarray(r.pos, r.end)).toString("utf8");
    }
    float(): number {
        if (this.pos + 4 > this.end) throw new Error("Afgebroken protobuf");
        const v = new DataView(
            this.buf.buffer,
            this.buf.byteOffset + this.pos,
            4,
        ).getFloat32(0, true);
        this.pos += 4;
        return v;
    }
    skip(wire: number) {
        if (wire === 0) this.varint();
        else if (wire === 1) this.pos += 8;
        else if (wire === 2) this.message();
        else if (wire === 5) this.pos += 4;
        else throw new Error("Onbekend protobuf-veldtype");
    }
    /** Volgend veld als [veldnummer, wire-type]. */
    field(): [number, number] {
        const key = this.varint();
        return [Math.floor(key / 8), key % 8];
    }
}

/** Leest alle voertuigen uit een FeedMessage; voertuigen zonder positie vallen af. */
export const parseVehiclePositions = (data: Uint8Array): LiveVehicle[] => {
    const out: LiveVehicle[] = [];
    const feed = new Reader(data);
    while (!feed.done) {
        const [num, wire] = feed.field();
        if (num !== 2 || wire !== 2) {
            feed.skip(wire);
            continue;
        }
        const entity = feed.message();
        let entityId = "";
        let vehicle: Reader | null = null;
        while (!entity.done) {
            const [n, w] = entity.field();
            if (n === 1 && w === 2) entityId = entity.string();
            else if (n === 4 && w === 2) vehicle = entity.message();
            else entity.skip(w);
        }
        if (!vehicle) continue;
        const v: LiveVehicle = {
            id: entityId,
            lat: NaN,
            lon: NaN,
            bearing: null,
            timestamp: null,
            routeId: null,
            tripId: null,
            label: null,
        };
        while (!vehicle.done) {
            const [n, w] = vehicle.field();
            if (n === 1 && w === 2) {
                const trip = vehicle.message();
                while (!trip.done) {
                    const [tn, tw] = trip.field();
                    if (tn === 1 && tw === 2) v.tripId = trip.string();
                    else if (tn === 5 && tw === 2) v.routeId = trip.string();
                    else trip.skip(tw);
                }
            } else if (n === 2 && w === 2) {
                const pos = vehicle.message();
                while (!pos.done) {
                    const [pn, pw] = pos.field();
                    if (pn === 1 && pw === 5) v.lat = pos.float();
                    else if (pn === 2 && pw === 5) v.lon = pos.float();
                    else if (pn === 3 && pw === 5) v.bearing = pos.float();
                    else pos.skip(pw);
                }
            } else if (n === 5 && w === 0) v.timestamp = vehicle.varint();
            else if (n === 8 && w === 2) {
                const desc = vehicle.message();
                while (!desc.done) {
                    const [dn, dw] = desc.field();
                    if (dn === 1 && dw === 2) v.id = desc.string() || v.id;
                    else if (dn === 2 && dw === 2) v.label = desc.string();
                    else desc.skip(dw);
                }
            } else vehicle.skip(w);
        }
        if (
            Number.isFinite(v.lat) &&
            Number.isFinite(v.lon) &&
            Math.abs(v.lat) <= 90 &&
            Math.abs(v.lon) <= 180
        )
            out.push(v);
    }
    return out;
};

/** Haalt de feed op en houdt het antwoord kort vast, zodat veel spelers één verzoek delen. */
export const createLiveVehicles = ({
    url,
    ttlMs = 10_000,
    fetcher = fetch,
}: {
    url: string;
    ttlMs?: number;
    fetcher?: typeof fetch;
}) => {
    let cache: { at: number; vehicles: LiveVehicle[] } | null = null;
    let inflight: Promise<LiveVehicle[]> | null = null;
    return async (): Promise<LiveVehicle[]> => {
        if (cache && Date.now() - cache.at < ttlMs) return cache.vehicles;
        inflight ??= (async () => {
            try {
                const res = await fetcher(url, {
                    signal: AbortSignal.timeout(8000),
                });
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                const vehicles = parseVehiclePositions(
                    new Uint8Array(await res.arrayBuffer()),
                );
                cache = { at: Date.now(), vehicles };
                return vehicles;
            } finally {
                inflight = null;
            }
        })();
        return inflight;
    };
};
