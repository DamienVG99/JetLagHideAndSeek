// Zoneplanner (/planner): teken of plak een speelzone en toets die aan de
// dienstregeling (GTFS) op de server. Zelfde wachtwoord als /admin.
import "leaflet/dist/leaflet.css";
import "leaflet-draw/dist/leaflet.draw.css";

import type { Geometry, MultiPolygon, Polygon } from "geojson";
import * as L from "leaflet";
import { useEffect, useMemo, useRef, useState } from "react";
import {
    CircleMarker,
    FeatureGroup,
    GeoJSON,
    MapContainer,
    Popup,
    TileLayer,
    useMap,
} from "react-leaflet";
import { EditControl } from "react-leaflet-draw";

import {
    JourneyLayers,
    JourneyPanel,
    useJourney,
} from "@/components/JourneyPlanner";
import { PlacePicker } from "@/components/PlacePicker";
import { Button } from "@/components/ui/button";
import { RawInput } from "@/components/ui/input";
import { localeChoice, setLocaleChoice, t } from "@/i18n";
import { adminRequest, PASSWORD_KEY } from "@/lib/admin-api";
import { openTutorialMenu } from "@/lib/tutorial";
import { cn } from "@/lib/utils";
import { determineMapBoundaries } from "@/maps/api";

type Zone = Polygon | MultiPolygon;
type Day = "weekday" | "saturday" | "sunday";
type LineOut = { name: string; kind: number; departures: number };
type StopOut = {
    id: number;
    name: string;
    lat: number;
    lon: number;
    departures: number;
    perHour: number[];
    lines: LineOut[];
};
type Analysis = {
    day: Day;
    from: number;
    to: number;
    hours: number;
    totals: { stops: number; withService: number; departures: number };
    truncated: boolean;
    stops: StopOut[];
    lines: (LineOut & { stops: number })[];
};
type FeedStatus = {
    code: string;
    url: string;
    imported: {
        importedAt: number;
        dates: Record<Day, string>;
        stops: number;
        lines: number;
        departures: number;
        bytes: number;
        routing?: { day: Day; bytes: number }[];
    } | null;
    job: {
        state: "downloading" | "importing" | "done" | "error";
        phase: string;
        percent?: number;
        error?: string;
    } | null;
};

const ZONE_KEY = "plannerZone";
const DAYS: Record<Day, string> = {
    weekday: t("Weekday (Tuesday)"),
    saturday: t("Saturday"),
    sunday: t("Sunday"),
};
const KINDS = [t("Tram"), t("Metro"), t("Train"), t("Bus"), t("Ferry")];
const PHASES: Record<string, string> = {
    download: t("Downloading the feed"),
    routes: t("Reading lines"),
    calendar: t("Reading the calendar"),
    trips: t("Reading trips"),
    stops: t("Reading stops"),
    stop_times: t("Counting departures"),
    save: t("Saving"),
    done: t("Done"),
};

/** Haalt een polygoon uit geplakte GeoJSON (Polygon, MultiPolygon, Feature of FeatureCollection). */
export const parseZone = (text: string): Zone => {
    const data = JSON.parse(text);
    const polygons: number[][][][] = [];
    const collect = (g: any) => {
        if (!g) return;
        if (g.type === "FeatureCollection") g.features.forEach(collect);
        else if (g.type === "Feature") collect(g.geometry);
        else if (g.type === "Polygon") polygons.push(g.coordinates);
        else if (g.type === "MultiPolygon") polygons.push(...g.coordinates);
    };
    collect(data);
    if (!polygons.length) throw new Error(t("No polygon found"));
    return polygons.length === 1
        ? { type: "Polygon", coordinates: polygons[0] }
        : { type: "MultiPolygon", coordinates: polygons };
};

const loadZone = (): Zone | null => {
    try {
        const text = localStorage.getItem(ZONE_KEY);
        return text ? parseZone(text) : null;
    } catch {
        return null;
    }
};

const FitZone = ({ zone }: { zone: Zone | null }) => {
    const map = useMap();
    useEffect(() => {
        if (!zone) return;
        const bounds = L.geoJSON(zone as Geometry).getBounds();
        // Eerst de afmeting laten kloppen, anders rekent fitBounds met een lege kaart.
        const timer = setTimeout(() => {
            map.invalidateSize();
            if (bounds.isValid()) map.fitBounds(bounds, { padding: [20, 20] });
        }, 300);
        return () => clearTimeout(timer);
    }, [zone, map]);
    return null;
};

const statusColor = (perHour: number, min: number) =>
    perHour <= 0 ? "#dc2626" : perHour < min ? "#f59e0b" : "#16a34a";

const sizeText = (bytes: number) =>
    bytes > 1e6
        ? `${Math.round(bytes / 1e6)} MB`
        : `${Math.round(bytes / 1e3)} kB`;

// ---------- Feeds ----------

const FeedPanel = ({
    password,
    feeds,
    busy,
    selected,
    select,
    reload,
}: {
    password: string;
    feeds: FeedStatus[];
    busy: string | null;
    selected: string;
    select: (code: string) => void;
    reload: () => void;
}) => {
    const [error, setError] = useState<string | null>(null);
    const feed = feeds.find((f) => f.code === selected) ?? feeds[0];
    if (!feed) return null;
    const running =
        feed.job?.state === "downloading" || feed.job?.state === "importing";

    const start = async () => {
        setError(null);
        const { status, body } = await adminRequest(
            `/admin/gtfs/${feed.code}/import`,
            password,
            { method: "POST", body: {} },
        );
        if (status !== 202) setError(body.error ?? `Error ${status}`);
        reload();
    };
    const remove = async () => {
        if (!confirm(t("Delete the stored timetable of this feed?"))) return;
        await adminRequest(`/admin/gtfs/${feed.code}`, password, {
            method: "DELETE",
        });
        reload();
    };

    return (
        <div className="flex flex-col gap-2 rounded-md border p-3 text-sm">
            <div className="flex items-center gap-2">
                <span className="font-semibold">{t("Timetable (GTFS)")}</span>
                {feeds.length > 1 && (
                    <select
                        className="rounded border bg-background px-1"
                        value={feed.code}
                        onChange={(e) => select(e.target.value)}
                    >
                        {feeds.map((f) => (
                            <option key={f.code} value={f.code}>
                                {f.code.toUpperCase()}
                            </option>
                        ))}
                    </select>
                )}
                {feeds.length === 1 && (
                    <span className="text-muted-foreground">
                        {feed.code.toUpperCase()}
                    </span>
                )}
            </div>
            {feed.imported ? (
                <p>
                    {t("Imported")}{" "}
                    {new Date(feed.imported.importedAt).toLocaleString()}:{" "}
                    {feed.imported.stops} {t("stops")}, {feed.imported.lines}{" "}
                    {t("lines")}, {sizeText(feed.imported.bytes)}.{" "}
                    {t("Typical days used")}:{" "}
                    {(Object.keys(DAYS) as Day[])
                        .map((d) => `${DAYS[d]} ${feed.imported!.dates[d]}`)
                        .join(", ")}
                    .
                </p>
            ) : (
                <p>
                    {t(
                        "No timetable imported yet. Importing downloads the feed once (a few hundred MB), keeps only a small summary and then deletes the download.",
                    )}
                </p>
            )}
            {running && (
                <p>
                    {PHASES[feed.job!.phase] ?? feed.job!.phase}
                    {feed.job!.percent !== undefined
                        ? ` ${feed.job!.percent}%`
                        : ""}
                    …
                </p>
            )}
            {feed.job?.state === "error" && (
                <p className="text-red-500">{feed.job.error}</p>
            )}
            {busy && busy !== feed.code && (
                <p className="text-muted-foreground">
                    {t("Another feed is being imported.")}
                </p>
            )}
            {error && <p className="text-red-500">{error}</p>}
            <div className="flex gap-2">
                <Button size="sm" disabled={!!busy} onClick={start}>
                    {feed.imported
                        ? t("Update timetable")
                        : t("Import timetable")}
                </Button>
                {feed.imported && !running && (
                    <Button size="sm" variant="outline" onClick={remove}>
                        {t("Delete")}
                    </Button>
                )}
            </div>
        </div>
    );
};

// ---------- Pagina ----------

export const ZonePlanner = () => {
    const [password, setPassword] = useState(
        () => sessionStorage.getItem(PASSWORD_KEY) ?? "",
    );
    const [input, setInput] = useState("");
    const [loginError, setLoginError] = useState<string | null>(null);
    const [feeds, setFeeds] = useState<FeedStatus[] | null>(null);
    const [busy, setBusy] = useState<string | null>(null);
    const [feedCode, setFeedCode] = useState("");
    const [zone, setZone] = useState<Zone | null>(loadZone);
    const [pasteText, setPasteText] = useState("");
    const [pasteError, setPasteError] = useState<string | null>(null);
    // Welke vervoerssoorten meetellen (bitmasker: 0 tram, 1 metro, 2 trein, 3 bus, 4 veer)
    const [modes, setModes] = useState(() => {
        const stored = Number(localStorage.getItem("plannerModes"));
        return stored >= 1 && stored <= 31 ? stored : 31;
    });
    const [day, setDay] = useState<Day>("weekday");
    const [from, setFrom] = useState(8);
    const [to, setTo] = useState(20);
    const [minPerHour, setMinPerHour] = useState(2);
    const [analysis, setAnalysis] = useState<Analysis | null>(null);
    const [analyzing, setAnalyzing] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [overrides, setOverrides] = useState<Record<number, boolean>>({});
    const [drawKey, setDrawKey] = useState(0);
    const drawn = useRef<L.FeatureGroup>(null);

    const login = async (pw: string) => {
        const { status, body } = await adminRequest("/admin/gtfs", pw);
        if (status === 200) {
            sessionStorage.setItem(PASSWORD_KEY, pw);
            setPassword(pw);
            setFeeds(body.feeds);
            setBusy(body.busy);
            setFeedCode((c) => c || body.feeds[0]?.code || "");
            setLoginError(null);
        } else {
            sessionStorage.removeItem(PASSWORD_KEY);
            setPassword("");
            setLoginError(
                status === 404
                    ? t("The timetable is switched off on this server.")
                    : (body.error ?? `Error ${status}`),
            );
        }
    };
    const reload = () => password && login(password);

    useEffect(() => {
        if (password) void login(password);
    }, []);

    // Tijdens een import regelmatig de voortgang ophalen.
    const importing = feeds?.some(
        (f) => f.job?.state === "downloading" || f.job?.state === "importing",
    );
    useEffect(() => {
        if (!importing) return;
        const timer = setInterval(() => void reload(), 2000);
        return () => clearInterval(timer);
    }, [importing, password]);

    useEffect(() => {
        try {
            if (zone) localStorage.setItem(ZONE_KEY, JSON.stringify(zone));
            else localStorage.removeItem(ZONE_KEY);
        } catch {
            // Te groot voor de opslag: de zone blijft dan alleen op deze pagina.
        }
        setAnalysis(null);
        setOverrides({});
    }, [zone]);

    const feed = feeds?.find((f) => f.code === feedCode);
    const journey = useJourney(password, feedCode, zone, modes);
    const journeyDays = (feed?.imported?.routing ?? []).map((r) => r.day);
    const zoneCenter = useMemo(() => {
        if (!zone) return null;
        const c = L.geoJSON(zone as Geometry)
            .getBounds()
            .getCenter();
        return { lat: c.lat, lon: c.lng };
    }, [zone]);

    const analyze = async () => {
        if (!zone || !feed) return;
        setAnalyzing(true);
        setError(null);
        const { status, body } = await adminRequest(
            `/admin/gtfs/${feed.code}/analyze`,
            password,
            { method: "POST", body: { zone, day, from, to, modes } },
        );
        setAnalyzing(false);
        if (status === 200) {
            setAnalysis(body);
            setOverrides({});
        } else setError(body.error ?? `Error ${status}`);
    };

    const isExcluded = (stop: StopOut) =>
        overrides[stop.id] ??
        (analysis ? stop.departures / analysis.hours < minPerHour : false);

    const summary = useMemo(() => {
        if (!analysis) return null;
        const ok = analysis.stops.filter((s) => !isExcluded(s)).length;
        const none = analysis.stops.filter((s) => s.departures === 0).length;
        return { ok, none, total: analysis.stops.length };
    }, [analysis, overrides, minPerHour]);

    const exportStops = () => {
        if (!analysis) return;
        const collection = {
            type: "FeatureCollection",
            features: analysis.stops.map((s) => ({
                type: "Feature",
                geometry: { type: "Point", coordinates: [s.lon, s.lat] },
                properties: {
                    name: s.name,
                    departures: s.departures,
                    excluded: isExcluded(s),
                    lines: s.lines.map((l) => l.name).join(", "),
                },
            })),
        };
        const url = URL.createObjectURL(
            new Blob([JSON.stringify(collection)], {
                type: "application/json",
            }),
        );
        const a = document.createElement("a");
        a.href = url;
        a.download = "zone-stops.geojson";
        a.click();
        URL.revokeObjectURL(url);
    };

    const usePasted = () => {
        try {
            setZone(parseZone(pasteText));
            setPasteError(null);
            setPasteText("");
        } catch (e) {
            setPasteError(e instanceof Error ? e.message : String(e));
        }
    };

    // Zelfde zonekeuze als de kaart in de app: een getekende veelhoek, of de
    // gekozen plaatsen (meegerekend wat erbij of eraf is gehaald).
    const [loadingZone, setLoadingZone] = useState(false);
    const fromApp = async () => {
        setLoadingZone(true);
        try {
            const drawnText = localStorage.getItem("polyGeoJSON");
            const collection =
                drawnText && drawnText !== "null"
                    ? JSON.parse(drawnText)
                    : await determineMapBoundaries();
            if (!collection?.features?.length)
                throw new Error(t("The map has no zone yet"));
            setZone(parseZone(JSON.stringify(collection)));
            setPasteError(null);
        } catch (e) {
            setPasteError(e instanceof Error ? e.message : String(e));
        } finally {
            setLoadingZone(false);
        }
    };

    const clearZone = () => {
        setZone(null);
        setDrawKey((k) => k + 1);
    };

    if (!password || !feeds) {
        return (
            <div className="mx-auto flex max-w-sm flex-col gap-3 p-6">
                <h1 className="text-2xl font-semibold">{t("Zone planner")}</h1>
                <form
                    className="flex flex-col gap-2"
                    onSubmit={(e) => {
                        e.preventDefault();
                        void login(input);
                    }}
                >
                    <RawInput
                        type="password"
                        placeholder={t("Admin password")}
                        autoComplete="current-password"
                        value={input}
                        onChange={(e) => setInput(e.target.value)}
                    />
                    <Button type="submit">{t("Log in")}</Button>
                </form>
                {loginError && (
                    <p className="text-sm text-red-500">{loginError}</p>
                )}
            </div>
        );
    }

    const base = import.meta.env.BASE_URL.replace(/\/$/, "");
    return (
        <div className="mx-auto flex max-w-5xl flex-col gap-3 p-4">
            <div className="flex items-center justify-between">
                <h1 className="text-2xl font-semibold">{t("Zone planner")}</h1>
                <div className="flex gap-2">
                    <select
                        className="rounded border bg-background px-1 text-sm"
                        aria-label={t("Language")}
                        value={localeChoice()}
                        onChange={(e) =>
                            setLocaleChoice(
                                e.target.value as "auto" | "nl" | "en",
                            )
                        }
                    >
                        <option value="auto">{t("Automatic")}</option>
                        <option value="nl">Nederlands</option>
                        <option value="en">English</option>
                    </select>
                    <Button
                        variant="ghost"
                        size="sm"
                        data-tutorial-id="tutorial-button"
                        onClick={openTutorialMenu}
                    >
                        {t("Tutorial")}
                    </Button>
                    <a href={`${base}/admin`}>
                        <Button variant="ghost" size="sm">
                            {t("Game admin")}
                        </Button>
                    </a>
                    <a href={`${base}/`}>
                        <Button variant="ghost" size="sm">
                            {t("Map")}
                        </Button>
                    </a>
                    <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                            sessionStorage.removeItem(PASSWORD_KEY);
                            setPassword("");
                            setFeeds(null);
                        }}
                    >
                        {t("Log out")}
                    </Button>
                </div>
            </div>

            <div data-tutorial-id="planner-feed">
                <FeedPanel
                    password={password}
                    feeds={feeds}
                    busy={busy}
                    selected={feedCode}
                    select={setFeedCode}
                    reload={() => void reload()}
                />
            </div>

            <div
                className="overflow-hidden rounded-md border"
                data-tutorial-id="planner-map"
                style={{ height: 420 }}
            >
                <MapContainer
                    center={[52.1, 5.3]}
                    zoom={7}
                    preferCanvas
                    style={{ height: "100%", width: "100%" }}
                >
                    <TileLayer
                        attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors; &copy; <a href="https://carto.com/attributions">CARTO</a>'
                        // Dezelfde tegels (en sleutel) als de kaart in de app.
                        url="https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png?key=cb1_2hdi_1_0b36dd202687c7d7c2b90861"
                        subdomains="abcd"
                        maxZoom={20}
                    />
                    <FitZone zone={zone} />
                    <JourneyLayers j={journey} />
                    {zone && (
                        <GeoJSON
                            key={JSON.stringify(zone).length + String(drawKey)}
                            data={zone as Geometry}
                            style={{ color: "#2563eb", fillOpacity: 0.08 }}
                        />
                    )}
                    <FeatureGroup ref={drawn} key={drawKey}>
                        <EditControl
                            position="topleft"
                            draw={{
                                polygon: { shapeOptions: { fillOpacity: 0.1 } },
                                rectangle: {
                                    shapeOptions: { fillOpacity: 0.1 },
                                },
                                circle: false,
                                circlemarker: false,
                                marker: false,
                                polyline: false,
                            }}
                            edit={{ edit: false, remove: false }}
                            onCreated={(e: any) => {
                                const geometry = e.layer.toGeoJSON().geometry;
                                drawn.current?.clearLayers();
                                setZone(geometry as Zone);
                            }}
                        />
                    </FeatureGroup>
                    {analysis?.stops.map((stop) => {
                        const excluded = isExcluded(stop);
                        return (
                            <CircleMarker
                                key={stop.id}
                                center={[stop.lat, stop.lon]}
                                radius={excluded ? 5 : 7}
                                pathOptions={{
                                    color: statusColor(
                                        stop.departures / analysis.hours,
                                        minPerHour,
                                    ),
                                    fillOpacity: excluded ? 0.2 : 0.8,
                                    weight: 2,
                                }}
                            >
                                <Popup>
                                    <b>{stop.name}</b>
                                    <br />
                                    {stop.departures} {t("departures")}
                                    {stop.lines.length > 0 && (
                                        <>
                                            <br />
                                            {stop.lines
                                                .slice(0, 8)
                                                .map(
                                                    (l) =>
                                                        `${l.name} (${l.departures})`,
                                                )
                                                .join(", ")}
                                        </>
                                    )}
                                </Popup>
                            </CircleMarker>
                        );
                    })}
                </MapContainer>
            </div>

            <div
                className="flex flex-col gap-2 rounded-md border p-3 text-sm"
                data-tutorial-id="planner-zone"
            >
                <div className="flex items-center justify-between">
                    <span className="font-semibold">{t("Zone")}</span>
                    <div className="flex gap-2">
                        <Button
                            size="sm"
                            variant="outline"
                            disabled={loadingZone}
                            onClick={() => void fromApp()}
                        >
                            {loadingZone
                                ? t("Loading...")
                                : t("Use the places chosen below as zone")}
                        </Button>
                        {zone && (
                            <Button
                                size="sm"
                                variant="outline"
                                onClick={clearZone}
                            >
                                {t("Clear zone")}
                            </Button>
                        )}
                    </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                    <PlacePicker className="m-0" />
                    <span className="text-muted-foreground">
                        {t(
                            "Search places like on the game map (add or exclude areas), then press the button.",
                        )}
                    </span>
                </div>
                <p className="text-muted-foreground">
                    {zone
                        ? t(
                              "Zone set. Draw a new one on the map to replace it, or paste GeoJSON below.",
                          )
                        : t(
                              "Draw a polygon or rectangle on the map, or paste GeoJSON below.",
                          )}
                </p>
                <textarea
                    className="h-20 rounded-md border bg-background p-2 font-mono text-xs"
                    placeholder={t(
                        "Paste GeoJSON (Polygon, MultiPolygon, Feature)",
                    )}
                    value={pasteText}
                    onChange={(e) => setPasteText(e.target.value)}
                />
                <div className="flex items-center gap-2">
                    <Button
                        size="sm"
                        disabled={!pasteText.trim()}
                        onClick={usePasted}
                    >
                        {t("Use GeoJSON")}
                    </Button>
                    {pasteError && (
                        <span className="text-red-500">{pasteError}</span>
                    )}
                </div>
            </div>

            <div
                className="flex flex-col gap-2 rounded-md border p-3 text-sm"
                data-tutorial-id="planner-transport"
            >
                <span className="font-semibold">{t("Transport types")}</span>
                <div className="flex flex-wrap gap-4">
                    {[2, 3, 1, 0, 4].map((kind) => (
                        <label key={kind} className="flex items-center gap-1">
                            <input
                                type="checkbox"
                                checked={(modes & (1 << kind)) !== 0}
                                onChange={() => {
                                    const next = modes ^ (1 << kind);
                                    // Minstens één soort moet aan blijven
                                    if (next === 0) return;
                                    setModes(next);
                                    localStorage.setItem(
                                        "plannerModes",
                                        String(next),
                                    );
                                }}
                            />
                            {KINDS[kind]}
                        </label>
                    ))}
                </div>
                <p className="text-muted-foreground">
                    {t(
                        "Only the checked types count for the timetable check and the journey planner. Press the check or show button again after changing.",
                    )}
                </p>
            </div>

            <div className="flex flex-col gap-2 rounded-md border p-3 text-sm">
                <span className="font-semibold">
                    {t("Check against timetable")}
                </span>
                <div className="flex flex-wrap items-end gap-3">
                    <label className="flex flex-col gap-1">
                        {t("Day")}
                        <select
                            className="rounded border bg-background p-1"
                            value={day}
                            onChange={(e) => setDay(e.target.value as Day)}
                        >
                            {(Object.keys(DAYS) as Day[]).map((d) => (
                                <option key={d} value={d}>
                                    {DAYS[d]}
                                </option>
                            ))}
                        </select>
                    </label>
                    <label className="flex flex-col gap-1">
                        {t("From (hour)")}
                        <select
                            className="rounded border bg-background p-1"
                            value={from}
                            onChange={(e) => {
                                const v = Number(e.target.value);
                                setFrom(v);
                                if (to <= v) setTo(Math.min(24, v + 1));
                            }}
                        >
                            {Array.from({ length: 24 }, (_, h) => (
                                <option key={h} value={h}>
                                    {String(h).padStart(2, "0")}:00
                                </option>
                            ))}
                        </select>
                    </label>
                    <label className="flex flex-col gap-1">
                        {t("Until (hour)")}
                        <select
                            className="rounded border bg-background p-1"
                            value={to}
                            onChange={(e) => setTo(Number(e.target.value))}
                        >
                            {Array.from({ length: 24 }, (_, h) => h + 1)
                                .filter((h) => h > from)
                                .map((h) => (
                                    <option key={h} value={h}>
                                        {String(h).padStart(2, "0")}:00
                                    </option>
                                ))}
                        </select>
                    </label>
                    <label className="flex flex-col gap-1">
                        {t("Minimum departures per hour")}
                        <RawInput
                            type="number"
                            min={0}
                            step={0.5}
                            className="w-24"
                            value={minPerHour}
                            onChange={(e) =>
                                setMinPerHour(
                                    Math.max(0, Number(e.target.value)),
                                )
                            }
                        />
                    </label>
                    <Button
                        disabled={!zone || !feed?.imported || analyzing}
                        onClick={analyze}
                    >
                        {analyzing ? t("Checking…") : t("Check zone")}
                    </Button>
                </div>
                {!feed?.imported && (
                    <p className="text-muted-foreground">
                        {t("Import the timetable first.")}
                    </p>
                )}
                {error && <p className="text-red-500">{error}</p>}
            </div>

            <div
                className="flex flex-col gap-2 rounded-md border p-3 text-sm"
                data-tutorial-id="planner-journey"
            >
                <span className="font-semibold">{t("Journey planner")}</span>
                <p className="text-muted-foreground">
                    {t(
                        "Pick a start and a time and see which stops you can reach within your time, by public transport and on foot.",
                    )}
                </p>
                <JourneyPanel
                    j={journey}
                    days={journeyDays}
                    zoneCenter={zoneCenter}
                />
            </div>

            {analysis && summary && (
                <div className="flex flex-col gap-3 rounded-md border p-3 text-sm">
                    <div
                        className={cn(
                            "rounded-md p-2",
                            summary.ok === 0
                                ? "bg-red-500/10"
                                : summary.ok / Math.max(summary.total, 1) < 0.5
                                  ? "bg-amber-500/10"
                                  : "bg-green-500/10",
                        )}
                    >
                        <p className="font-semibold">
                            {summary.ok} {t("of")} {summary.total}{" "}
                            {t("stops meet the minimum")} ({minPerHour}{" "}
                            {t("departures per hour")}).
                        </p>
                        <p>
                            {summary.none}{" "}
                            {t("stops have no service at all in this window")}.{" "}
                            {analysis.totals.departures}{" "}
                            {t("departures in total")}, {analysis.lines.length}{" "}
                            {t("lines")}.
                        </p>
                        {analysis.truncated && (
                            <p>
                                {t(
                                    "Only the busiest stops are listed; the totals count all stops.",
                                )}
                            </p>
                        )}
                        <p className="text-xs text-muted-foreground">
                            {t(
                                "Counts are departures on a typical day; the last stop of a trip can count too.",
                            )}
                        </p>
                    </div>

                    <div>
                        <div className="mb-1 flex items-center justify-between">
                            <span className="font-semibold">{t("Lines")}</span>
                        </div>
                        <ul className="grid max-h-48 grid-cols-1 gap-x-4 overflow-y-auto sm:grid-cols-2">
                            {analysis.lines.slice(0, 60).map((l) => (
                                <li key={`${l.kind}|${l.name}`}>
                                    {KINDS[l.kind]} {l.name}: {l.departures}{" "}
                                    {t("departures")}, {l.stops} {t("stops")}
                                </li>
                            ))}
                        </ul>
                    </div>

                    <div>
                        <div className="mb-1 flex items-center justify-between">
                            <span className="font-semibold">
                                {t("Stops (unchecked = left out of the game)")}
                            </span>
                            <Button
                                size="sm"
                                variant="outline"
                                onClick={exportStops}
                            >
                                {t("Download as GeoJSON")}
                            </Button>
                        </div>
                        <ul className="max-h-96 overflow-y-auto">
                            {analysis.stops.map((s) => (
                                <li key={s.id}>
                                    <label className="flex cursor-pointer items-start gap-2 py-0.5">
                                        <input
                                            type="checkbox"
                                            checked={!isExcluded(s)}
                                            onChange={() =>
                                                setOverrides((o) => ({
                                                    ...o,
                                                    [s.id]: !isExcluded(s),
                                                }))
                                            }
                                        />
                                        <span
                                            className="mt-1.5 inline-block h-2.5 w-2.5 shrink-0 rounded-full"
                                            style={{
                                                background: statusColor(
                                                    s.departures /
                                                        analysis.hours,
                                                    minPerHour,
                                                ),
                                            }}
                                        />
                                        <span>
                                            <b>{s.name}</b>: {s.departures}{" "}
                                            {t("departures")}
                                            {s.lines.length > 0 &&
                                                ` (${s.lines
                                                    .slice(0, 5)
                                                    .map((l) => l.name)
                                                    .join(
                                                        ", ",
                                                    )}${s.lines.length > 5 ? ", …" : ""})`}
                                        </span>
                                    </label>
                                </li>
                            ))}
                        </ul>
                    </div>
                </div>
            )}
        </div>
    );
};
