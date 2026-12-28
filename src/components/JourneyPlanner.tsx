// Reisplanner op /planner: welke haltes haal je vanaf een startpunt binnen een
// tijdsbudget, met OV én lopen. Het rekenwerk gebeurt op de server (GTFS).
import type { MultiPolygon, Polygon } from "geojson";
import { useMemo, useState } from "react";
import {
    Circle,
    CircleMarker,
    Polyline,
    Popup,
    Tooltip,
    useMapEvents,
} from "react-leaflet";

import { Button } from "@/components/ui/button";
import { RawInput } from "@/components/ui/input";
import { t } from "@/i18n";
import { adminRequest } from "@/lib/admin-api";

type Zone = Polygon | MultiPolygon;
type Day = "weekday" | "saturday" | "sunday";
type Point = { lat: number; lon: number };
export type ReachedStop = {
    id: number;
    name: string;
    lat: number;
    lon: number;
    minutes: number;
    transfers: number;
    walkMeters: number;
    byTransit: boolean;
    /** Vertrekken per dag vanaf deze halte (toegestane soorten vervoer). */
    departures?: number;
};
type LegPoint = {
    stop: number | null;
    lat: number;
    lon: number;
    name: string | null;
};
export type Leg =
    | {
          type: "walk";
          from: LegPoint;
          to: LegPoint;
          minutes: number;
          meters: number;
      }
    | {
          type: "transit";
          from: LegPoint;
          to: LegPoint;
          dep: number;
          arr: number;
          stops: number;
          /** Lijn over het echte spoor of de weg; null zonder lijnvormen. */
          path: [number, number][] | null;
          lineName: string;
          lineKind: number;
      };

const KINDS = [t("Tram"), t("Metro"), t("Train"), t("Bus"), t("Ferry")];
const DETOUR = 1.3;

const clock = (minutes: number) => {
    const m = Math.round(minutes);
    return `${String(Math.floor(m / 60) % 24).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
};

const inRing = (lon: number, lat: number, ring: number[][]) => {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [xi, yi] = ring[i];
        const [xj, yj] = ring[j];
        if (
            yi > lat !== yj > lat &&
            lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi
        )
            inside = !inside;
    }
    return inside;
};
const inZone = (zone: Zone | null, lon: number, lat: number) => {
    if (!zone) return false;
    const polygons =
        zone.type === "Polygon" ? [zone.coordinates] : zone.coordinates;
    return polygons.some(
        (rings) =>
            inRing(lon, lat, rings[0]) &&
            !rings.slice(1).some((hole) => inRing(lon, lat, hole)),
    );
};

export type Journey = ReturnType<typeof useJourney>;

export const useJourney = (
    password: string,
    feedCode: string,
    zone: Zone | null,
    modes: number,
) => {
    const [start, setStart] = useState<Point | null>(null);
    const [picking, setPicking] = useState(false);
    const [day, setDay] = useState<Day>("weekday");
    const [time, setTime] = useState("10:00");
    const [budget, setBudget] = useState(60);
    const [walkKmh, setWalkKmh] = useState(5);
    const [maxWalkM, setMaxWalkM] = useState(500);
    const [maxTransfers, setMaxTransfers] = useState(4);
    const [stops, setStops] = useState<ReachedStop[] | null>(null);
    const [truncated, setTruncated] = useState(false);
    const [legs, setLegs] = useState<Leg[] | null>(null);
    const [target, setTarget] = useState<ReachedStop | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    // De parameters van de laatste berekening (de kaart toont die, niet wat je daarna typt).
    const [used, setUsed] = useState<{
        budget: number;
        walkKmh: number;
    } | null>(null);

    const minutesOfDay = () => {
        const [h, m] = time.split(":").map(Number);
        return (h || 0) * 60 + (m || 0);
    };
    const body = () => ({
        lat: start!.lat,
        lon: start!.lon,
        day,
        time: minutesOfDay(),
        budget,
        walkKmh,
        maxWalkM,
        maxTransfers,
        modes,
    });

    const run = async () => {
        if (!start) return;
        setBusy(true);
        setError(null);
        setLegs(null);
        setTarget(null);
        const { status, body: res } = await adminRequest(
            `/admin/gtfs/${feedCode}/reach`,
            password,
            { method: "POST", body: body() },
        );
        setBusy(false);
        if (status === 200) {
            setStops(res.stops);
            setTruncated(res.truncated);
            setUsed({ budget, walkKmh });
        } else setError(res.error ?? `Error ${status}`);
    };

    const showRoute = async (stop: ReachedStop) => {
        setTarget(stop);
        setLegs(null);
        const { status, body: res } = await adminRequest(
            `/admin/gtfs/${feedCode}/route`,
            password,
            { method: "POST", body: { ...body(), target: stop.id } },
        );
        if (status === 200) setLegs(res.legs);
        else setError(res.error ?? `Error ${status}`);
    };

    const inZoneCount = useMemo(
        () =>
            stops && zone
                ? stops.filter((s) => inZone(zone, s.lon, s.lat)).length
                : null,
        [stops, zone],
    );

    // Voorgestelde verstopplekken: haltes die je alleen met flink lopen of meerdere
    // overstappen haalt, binnen de zone en de tijd, die ver uit elkaar liggen.
    const suggestions = useMemo(() => {
        if (!stops) return [];
        const inside = zone
            ? stops.filter((s) => inZone(zone, s.lon, s.lat))
            : stops;
        // Liever haltes die je met het openbaar vervoer haalt (veel overstappen of
        // een flinke loop vanaf de halte) dan haltes die je alleen lopend bereikt.
        const hard = (s: ReachedStop) =>
            s.byTransit && (s.transfers >= 2 || s.walkMeters >= 500);
        // Een halte met weinig vertrekken is een betere verstopplek: kleine bonus
        // die kleiner wordt naarmate er meer vertrekken per uur zijn.
        const sparse = (s: ReachedStop) =>
            s.departures === undefined ? 0 : 1000 / (1 + s.departures / 16);
        const score = (s: ReachedStop) =>
            s.transfers * 600 + s.walkMeters + sparse(s);
        const ranked = [...inside].sort((a, b) => score(b) - score(a));
        const far = (a: ReachedStop, b: ReachedStop) =>
            Math.hypot((a.lat - b.lat) * 110540, (a.lon - b.lon) * 68000) > 400;
        const pick: ReachedStop[] = [];
        // Eerst echt lastige haltes, dan alle haltes met OV, en pas daarna de rest
        for (const filter of [
            hard,
            (s: ReachedStop) => s.byTransit,
            () => true,
        ]) {
            for (const s of ranked) {
                if (pick.length >= 8) break;
                if (pick.includes(s) || !filter(s)) continue;
                if (pick.every((p) => far(p, s))) pick.push(s);
            }
            if (pick.length >= 5) break;
        }
        return pick;
    }, [stops, zone]);

    return {
        suggestions,
        start,
        setStart,
        picking,
        setPicking,
        day,
        setDay,
        time,
        setTime,
        budget,
        setBudget,
        walkKmh,
        setWalkKmh,
        maxWalkM,
        setMaxWalkM,
        maxTransfers,
        setMaxTransfers,
        stops,
        truncated,
        legs,
        target,
        busy,
        error,
        used,
        run,
        showRoute,
        inZoneCount,
        zone,
    };
};

// ---------- Op de kaart ----------

const colorFor = (minutes: number, budget: number) =>
    `hsl(${Math.round(140 + 110 * Math.min(1, minutes / Math.max(budget, 1)))} 70% 45%)`;

export const JourneyLayers = ({ j }: { j: Journey }) => {
    useMapEvents({
        click(e) {
            if (!j.picking) return;
            j.setStart({ lat: e.latlng.lat, lon: e.latlng.lng });
            j.setPicking(false);
        },
    });

    // Looprondjes vanaf bereikte haltes: per vakje van ~250 m de halte met de meeste tijd over
    const walkCircles = useMemo(() => {
        if (!j.stops || !j.used) return [];
        const best = new Map<string, { stop: ReachedStop; left: number }>();
        for (const stop of j.stops) {
            const left = j.used.budget - stop.minutes;
            if (left < 2) continue;
            const key = `${Math.round(stop.lat / 0.0025)}|${Math.round(stop.lon / 0.004)}`;
            const old = best.get(key);
            if (!old || left > old.left) best.set(key, { stop, left });
        }
        return [...best.values()].map(({ stop, left }) => ({
            id: stop.id,
            lat: stop.lat,
            lon: stop.lon,
            radius: (left * j.used!.walkKmh * 1000) / 60 / DETOUR,
        }));
    }, [j.stops, j.used]);

    return (
        <>
            {j.start && j.used && (
                <Circle
                    center={[j.start.lat, j.start.lon]}
                    radius={
                        (j.used.budget * j.used.walkKmh * 1000) / 60 / DETOUR
                    }
                    pathOptions={{
                        color: "#7c3aed",
                        weight: 1,
                        dashArray: "4 6",
                        fillOpacity: 0.03,
                    }}
                />
            )}
            {walkCircles.map((c) => (
                <Circle
                    key={c.id}
                    center={[c.lat, c.lon]}
                    radius={c.radius}
                    pathOptions={{
                        stroke: false,
                        fillColor: "#7c3aed",
                        fillOpacity: 0.07,
                    }}
                    interactive={false}
                />
            ))}
            {j.stops?.map((s) => (
                <CircleMarker
                    key={s.id}
                    center={[s.lat, s.lon]}
                    radius={4}
                    pathOptions={{
                        color: colorFor(s.minutes, j.used?.budget ?? j.budget),
                        fillColor: colorFor(
                            s.minutes,
                            j.used?.budget ?? j.budget,
                        ),
                        fillOpacity: 0.9,
                        weight: 1,
                    }}
                >
                    <Popup>
                        <b>{s.name}</b>
                        <br />
                        {Math.round(s.minutes)} {t("min")}
                        {s.byTransit
                            ? ` · ${s.transfers} ${t("transfers")}`
                            : ` · ${t("on foot")}`}
                        <br />
                        <button
                            className="mt-1 text-blue-600 underline"
                            onClick={() => void j.showRoute(s)}
                        >
                            {t("Show route")}
                        </button>
                    </Popup>
                </CircleMarker>
            ))}
            {j.suggestions.map((s, i) => (
                <CircleMarker
                    key={`sug-${s.id}`}
                    center={[s.lat, s.lon]}
                    radius={10}
                    pathOptions={{
                        color: "#f59e0b",
                        fillColor: "#f59e0b",
                        fillOpacity: 0.35,
                        weight: 3,
                    }}
                >
                    <Tooltip permanent direction="top">
                        {i + 1}
                    </Tooltip>
                </CircleMarker>
            ))}
            {j.legs?.map((leg, i) => (
                <Polyline
                    key={i}
                    positions={
                        leg.type === "transit" &&
                        leg.path &&
                        leg.path.length > 1
                            ? leg.path
                            : [
                                  [leg.from.lat, leg.from.lon],
                                  [leg.to.lat, leg.to.lon],
                              ]
                    }
                    pathOptions={
                        leg.type === "walk"
                            ? { color: "#6b7280", weight: 4, dashArray: "2 8" }
                            : { color: "#dc2626", weight: 5 }
                    }
                />
            ))}
            {j.start && (
                <CircleMarker
                    center={[j.start.lat, j.start.lon]}
                    radius={8}
                    pathOptions={{
                        color: "#fff",
                        fillColor: "#7c3aed",
                        fillOpacity: 1,
                        weight: 2,
                    }}
                />
            )}
        </>
    );
};

// ---------- Paneel onder de kaart ----------

export const JourneyPanel = ({
    j,
    days,
    zoneCenter,
}: {
    j: Journey;
    /** Dagsoorten waarvoor reisgegevens bestaan. */
    days: Day[];
    zoneCenter: Point | null;
}) => {
    const dayNames: Record<Day, string> = {
        weekday: t("Weekday (Tuesday)"),
        saturday: t("Saturday"),
        sunday: t("Sunday"),
    };
    if (!days.length)
        return (
            <p className="text-muted-foreground">
                {t(
                    "No journey data yet. Update the timetable (this stores the routes for the journey planner).",
                )}
            </p>
        );
    const field = "flex flex-col gap-1";
    return (
        <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-2">
                <Button
                    size="sm"
                    variant={j.picking ? "default" : "outline"}
                    onClick={() => j.setPicking(!j.picking)}
                >
                    {j.picking
                        ? t("Click on the map…")
                        : t("Choose start on the map")}
                </Button>
                {zoneCenter && (
                    <Button
                        size="sm"
                        variant="outline"
                        onClick={() => j.setStart(zoneCenter)}
                    >
                        {t("Start in the middle of the zone")}
                    </Button>
                )}
                <span className="text-muted-foreground">
                    {j.start
                        ? `${j.start.lat.toFixed(4)}, ${j.start.lon.toFixed(4)}`
                        : t("No start chosen yet")}
                </span>
            </div>
            <div className="flex flex-wrap items-end gap-3">
                <label className={field}>
                    {t("Day")}
                    <select
                        className="rounded border bg-background p-1"
                        value={j.day}
                        onChange={(e) => j.setDay(e.target.value as Day)}
                    >
                        {days.map((d) => (
                            <option key={d} value={d}>
                                {dayNames[d]}
                            </option>
                        ))}
                    </select>
                </label>
                <label className={field}>
                    {t("Departure time")}
                    <RawInput
                        type="time"
                        className="w-28"
                        value={j.time}
                        onChange={(e) => j.setTime(e.target.value)}
                    />
                </label>
                <label className={field}>
                    {t("Time available (minutes)")}
                    <RawInput
                        type="number"
                        min={1}
                        max={360}
                        className="w-24"
                        value={j.budget}
                        onChange={(e) => j.setBudget(Number(e.target.value))}
                    />
                </label>
                <label className={field}>
                    {t("Walking speed (km/h)")}
                    <RawInput
                        type="number"
                        min={1}
                        max={15}
                        step={0.5}
                        className="w-24"
                        value={j.walkKmh}
                        onChange={(e) => j.setWalkKmh(Number(e.target.value))}
                    />
                </label>
                <label className={field}>
                    {t("Longest walk between stops (m)")}
                    <RawInput
                        type="number"
                        min={0}
                        max={2000}
                        step={50}
                        className="w-28"
                        value={j.maxWalkM}
                        onChange={(e) => j.setMaxWalkM(Number(e.target.value))}
                    />
                </label>
                <label className={field}>
                    {t("Max. transfers")}
                    <RawInput
                        type="number"
                        min={0}
                        max={8}
                        className="w-20"
                        value={j.maxTransfers}
                        onChange={(e) =>
                            j.setMaxTransfers(Number(e.target.value))
                        }
                    />
                </label>
                <Button
                    disabled={!j.start || j.busy}
                    onClick={() => void j.run()}
                >
                    {j.busy ? t("Calculating…") : t("Show reachable stops")}
                </Button>
            </div>
            {j.error && <p className="text-red-500">{j.error}</p>}
            {j.stops && (
                <div className="rounded-md bg-muted/40 p-2">
                    <p className="font-semibold">
                        {j.stops.length}
                        {j.truncated ? "+" : ""} {t("stops reachable")}
                        {j.inZoneCount !== null &&
                            ` (${j.inZoneCount} ${t("inside the zone")})`}
                        .
                    </p>
                    <p className="text-xs text-muted-foreground">
                        {t(
                            "Green is close, purple is almost out of time. The faint purple circles show how far you can still walk from each stop. Click a stop for the route.",
                        )}
                    </p>
                </div>
            )}
            {j.suggestions.length > 0 && (
                <div className="rounded-md border p-2">
                    <p className="font-semibold">
                        {t("Suggested hiding spots")}
                    </p>
                    <p className="text-xs text-muted-foreground">
                        {t(
                            "Stops in your zone that you only reach with a lot of walking, several transfers or few departures, spread apart.",
                        )}
                    </p>
                    <ol className="mt-1 list-decimal pl-5">
                        {j.suggestions.map((s) => (
                            <li key={s.id}>
                                <button
                                    className="text-left underline"
                                    onClick={() => void j.showRoute(s)}
                                >
                                    {s.name}
                                </button>
                                : {Math.round(s.minutes)} {t("min")},{" "}
                                {s.transfers} {t("transfers")}
                                {s.walkMeters > 0 &&
                                    `, ${s.walkMeters} m ${t("walking")}`}
                                {s.departures !== undefined &&
                                    `, ${s.departures} ${t("departures per day")}`}
                            </li>
                        ))}
                    </ol>
                </div>
            )}
            {j.target && (
                <div className="rounded-md border p-2">
                    <p className="font-semibold">
                        {t("Route to")} {j.target.name}
                    </p>
                    {!j.legs && <p>{t("Calculating…")}</p>}
                    <ol className="list-decimal pl-5">
                        {j.legs?.map((leg, i) => (
                            <li key={i}>
                                {leg.type === "walk" ? (
                                    <>
                                        {t("Walk")} {Math.round(leg.minutes)}{" "}
                                        {t("min")} ({leg.meters} m) {t("to")}{" "}
                                        {leg.to.name}
                                    </>
                                ) : (
                                    <>
                                        {KINDS[leg.lineKind]} {leg.lineName}:{" "}
                                        {leg.from.name} {clock(leg.dep)} →{" "}
                                        {leg.to.name} {clock(leg.arr)} (
                                        {leg.stops} {t("stops")})
                                    </>
                                )}
                            </li>
                        ))}
                    </ol>
                </div>
            )}
        </div>
    );
};
