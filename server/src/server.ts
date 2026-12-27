// HTTP-API en live verbinding (WebSocket) van de spelserver.
//
//   GET  /healthcheck
//   GET  /api/content                 samenvatting kaarten/regels (zonder teksten)
//   POST /api/content/reload          bestanden opnieuw inlezen (beheer of lokaal)
//   GET  /api/tiles/map.pmtiles       eigen kaartbestand (Range), zie tiles.ts
//   *    /api/admin/...                beheer, zie admin.ts (X-Admin-Password)
//   POST /api/games            {name} nieuw spel; jij bent spelleider
//   POST /api/games/:code/join {name} meedoen
//   POST /api/groups           {name} nieuwe speelgroep (eindstand over spellen)
//   GET  /api/groups/:code            stand van de groep
//   POST /api/games/:code/group {groupCode|null} spel aan groep koppelen (spelleider)
//   GET  /api/games/:code             stand (Authorization: Bearer <token>)
//   POST /api/games/:code/actions {action}
//   POST /api/games/:code/photos?key=N  foto als antwoord op een foto-vraag
//        (alleen het verstopteam; body = het plaatje, max 5 MB, jpeg/png/webp)
//   POST /api/games/:code/photos?curse=ID[&roll=N]  bewijs bij de casting cost van een curse
//        (alleen het verstopteam; body = foto (max 5 MB) of video mp4/mov/webm (max 40 MB))
//   POST /api/games/:code/photos?curse=ID&claim=1  bewijs van de zoekers dat een curse-opdracht klaar is
//        (alleen zoekers; als de curse bewijs vraagt)
//   GET  /api/games/:code/photos/:id    foto van een beantwoorde foto-vraag of bewijs
//   WS   /api/games/:code/ws?token=   stand bij elke wijziging
import { isSeeking } from "./round.ts";
import {
    updateEndgame,
    updateTimeTraps,
    visiblePositions,
    withSpeed,
} from "./endgame.ts";
import {
    createServer as createHttpServer,
    type IncomingMessage,
    type ServerResponse,
} from "node:http";

import { randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { WebSocket, WebSocketServer } from "ws";
import { z } from "zod";

import { createAdmin } from "./admin.ts";
import { createGtfs, localDay, type Feed } from "./gtfs.ts";
import {
    isReachable,
    modesFromStopFilters,
    reachContext,
    type ReachedStop,
} from "./hiding-reach.ts";
import type { Bounds } from "./gtfs-vehicles.ts";
import { createLiveVehicles, type LiveVehicle } from "./gtfs-realtime.ts";
import { type BackupData, scheduleBackups } from "./backup.ts";
import { checkOverpass, createAlerter } from "./monitor.ts";
import { createPush, gameEvents, type Note, timerEvents } from "./notify.ts";
import { both, pickLang, translate } from "./i18n.ts";
import { describeIssue } from "./issues.ts";
import { type Content, loadContent, summarizeContent } from "./content.ts";
import {
    addPlayer,
    answerPhoto,
    payCurse,
    claimCurseDone,
    type CurseProof,
    applyAction,
    createGame,
    type Game,
    GameError,
    normalizeCode,
    viewFor,
} from "./game.ts";
import {
    computeStanding,
    newGroupCode,
    normalizeGroupCode,
    resultsOf,
} from "./groups.ts";
import { type Limit, clientAddress, createLimiter } from "./ratelimit.ts";
import { Store } from "./store.ts";
import { serveTiles } from "./tiles.ts";

const MAX_BODY_BYTES = 2_000_000;
/** Maximale grootte van een foto (foto-vragen). */
export const MAX_PHOTO_BYTES = 5 * 1024 * 1024;
/** Maximale grootte van een video (bewijs bij een casting cost). */
export const MAX_VIDEO_BYTES = 40 * 1024 * 1024;

/** Toegestane soorten foto, met de eerste bytes waaraan je ze herkent. */
const PHOTO_TYPES: Record<string, (b: Buffer) => boolean> = {
    "image/jpeg": (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
    "image/png": (b) =>
        b.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")),
    "image/webp": (b) =>
        b.subarray(0, 4).toString("latin1") === "RIFF" &&
        b.subarray(8, 12).toString("latin1") === "WEBP",
    // Video (alleen als bewijs bij een curse): mp4/mov ("ftyp") en webm
    "video/mp4": (b) => b.subarray(4, 8).toString("latin1") === "ftyp",
    "video/quicktime": (b) => b.subarray(4, 8).toString("latin1") === "ftyp",
    "video/webm": (b) =>
        b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3,
};

export type ServerOptions = {
    dataDir: string;
    adminPassword?: string;
    /** Contact voor de pushdiensten: https://jouw-domein of mailto:... */
    pushSubject?: string;
    /** Aantal proxies (Traefik) voor de server; bepaalt het adres uit X-Forwarded-For. */
    trustedProxies?: number;
    /** Limieten per adres; bedoeld voor tests. */
    limits?: { create?: Limit; join?: Limit };
    /** Aantal back-ups dat bewaard blijft (0 = geen automatische back-ups). */
    backupKeep?: number;
    /** Uur van de dag (0-23, servertijd) voor de dagelijkse back-up; leeg = geen. */
    backupHour?: number;
    /** Adres van de eigen Overpass-server, voor de status op de beheerpagina. */
    overpassUrl?: string;
    /** GTFS-feeds voor de zoneplanner (code + url); leeg = zoneplanner uit. */
    gtfsFeeds?: Feed[];
    /** Geheugen voor het GTFS-importproces (MB). */
    gtfsMemoryMb?: number;
    /** Dagsoorten waarvoor de reisplanner-gegevens bewaard worden (leeg = geen). */
    gtfsRoutingDays?: ("weekday" | "saturday" | "sunday")[];
    /** GTFS-realtime VehiclePositions (protobuf) voor live voertuigen; leeg = geen live posities. */
    vehiclePositionsUrl?: string;
    /** Webhook voor meldingen bij nieuwe fouten van telefoons. */
    alertWebhookUrl?: string;
    /** Zet een back-up terug (sluit de server en start opnieuw); zonder dit is terugzetten uit. */
    onRestore?: (data: BackupData) => void | Promise<void>;
};

export const createServer = async ({
    dataDir,
    adminPassword,
    pushSubject,
    trustedProxies = 1,
    limits,
    backupKeep = 7,
    backupHour,
    overpassUrl,
    gtfsFeeds,
    gtfsMemoryMb,
    gtfsRoutingDays,
    vehiclePositionsUrl,
    alertWebhookUrl,
    onRestore,
}: ServerOptions) => {
    const alerter = createAlerter(alertWebhookUrl);
    const store = new Store(dataDir);
    const push = await createPush(
        dataDir,
        store,
        pushSubject || "mailto:noreply@example.com",
    );
    const notify = (game: Game, note: Note, except?: string) =>
        push
            .send(game, note, except)
            .catch((error) =>
                console.warn("Meldingen mislukt:", error?.message),
            );
    let content: Content = await loadContent(dataDir);
    const reloadContent = async () => {
        content = await loadContent(dataDir);
        if (!content.ok) {
            console.warn("Kaarten/regels bevatten fouten:", content.errors);
        }
        return content;
    };
    if (!content.ok) console.warn("Kaarten/regels:", content.errors);

    /** Open verbindingen per spel. */
    const sockets = new Map<string, Set<{ ws: WebSocket; playerId: string }>>();

    const broadcast = (game: Game) => {
        for (const client of sockets.get(game.code) ?? []) {
            if (!game.players.some((p) => p.id === client.playerId)) {
                // Verwijderd uit het spel
                client.ws.close(4403, "Verwijderd uit het spel");
                continue;
            }
            if (client.ws.readyState === WebSocket.OPEN) {
                client.ws.send(
                    JSON.stringify({
                        type: "state",
                        game: viewFor(game, client.playerId),
                    }),
                );
            }
        }
    };

    // Fouten van telefoons (src/lib/errorReporting.ts): in het geheugen,
    // samengevoegd per melding, met een limiet per adres.
    type ClientError = {
        message: string;
        stack: string | null;
        page: string | null;
        userAgent: string | null;
        first: number;
        last: number;
        count: number;
    };
    const clientErrors = new Map<string, ClientError>();
    const errorBudget = new Map<string, { count: number; reset: number }>();
    const text = (value: unknown, max: number) =>
        typeof value === "string" && value ? value.slice(0, max) : null;

    // Spel maken en meedoen: per adres begrensd, tegen misbruik en het
    // raden van spelcodes.
    const createGameLimiter = createLimiter(
        limits?.create ?? { max: 20, windowMs: 60 * 60 * 1000 },
    );
    const joinLimiter = createLimiter(
        limits?.join ?? { max: 30, windowMs: 10 * 60 * 1000 },
    );
    const limited = (
        limiter: ReturnType<typeof createLimiter>,
        req: IncomingMessage,
    ) => {
        if (!limiter.take(clientAddress(req, trustedProxies))) {
            throw new GameError(
                "Te veel pogingen, probeer het later opnieuw",
                429,
            );
        }
    };

    const recordClientError = (req: IncomingMessage, body: any) => {
        const address = clientAddress(req, trustedProxies);
        const now = Date.now();
        const budget = errorBudget.get(address);
        if (budget && now < budget.reset && budget.count >= 60) return;
        errorBudget.set(
            address,
            budget && now < budget.reset
                ? { ...budget, count: budget.count + 1 }
                : { count: 1, reset: now + 60 * 60 * 1000 },
        );
        const message = text(body?.message, 500);
        if (!message) return;
        const stack = text(body?.stack, 2000);
        const key = `${message}\n${stack ?? ""}`;
        const known = clientErrors.get(key);
        if (known) {
            known.count++;
            known.last = now;
            return;
        }
        console.warn("Fout in de app:", message);
        alerter.notify(
            `${message} (${text(body?.page, 100) ?? "onbekende pagina"})`,
        );
        clientErrors.set(key, {
            message,
            stack,
            page: text(body?.page, 200),
            userAgent: text(body?.userAgent, 200),
            first: now,
            last: now,
            count: 1,
        });
        // Alleen de laatste 100 bewaren
        while (clientErrors.size > 100) {
            clientErrors.delete(clientErrors.keys().next().value!);
        }
    };

    const gtfs = gtfsFeeds?.length
        ? createGtfs({
              dataDir,
              feeds: gtfsFeeds,
              importMemoryMb: gtfsMemoryMb,
              routingDays: gtfsRoutingDays,
          })
        : undefined;
    /**
     * Haltes die de verstopper vanaf zijn startplek binnen de tijd kan halen
     * ("verstoppen volgens de dienstregeling"), of null als de regel uit staat.
     */
    const reachableStops = async (
        game: Game,
    ): Promise<{
        stops: ReachedStop[];
        from: { lat: number; lng: number };
        minutes: number;
    } | null> => {
        const { context, missingStart } = reachContext(game);
        if (missingStart)
            throw new GameError(
                "De startplek van het verstopteam is nog niet bekend. Wacht tot de telefoon van een verstopper zijn plek heeft doorgegeven.",
                409,
            );
        if (!context) return null;
        const feed = await gtfs?.simulationFeed(new Date(context.at));
        if (!gtfs || !feed)
            throw new GameError(
                "Verstoppen volgens de dienstregeling kan niet: er is geen dienstregeling voor deze dag geïmporteerd.",
                409,
            );
        const { day, minutes: time } = localDay(new Date(context.at));
        const result = (await gtfs.reach(feed, {
            lat: context.from.lat,
            lon: context.from.lng,
            day,
            time,
            budget: Math.min(360, context.minutes),
            modes: modesFromStopFilters(game.options.stopFilters),
        })) as { stops: ReachedStop[] };
        return {
            stops: result.stops,
            from: context.from,
            minutes: context.minutes,
        };
    };
    const liveVehicles = vehiclePositionsUrl
        ? createLiveVehicles({ url: vehiclePositionsUrl })
        : undefined;
    // Gesimuleerde voertuigen even onthouden: alle telefoons vragen om de paar seconden
    const simCache = new Map<string, { at: number; body: unknown }>();
    const MAX_VEHICLES = 1500;
    const MAX_LIVE_VEHICLES = 1500;
    /** Live voertuigen zonder melding van de laatste 15 minuten laten we weg. */
    const LIVE_MAX_AGE_S = 900;
    const vehiclesFor = async (
        mode: "live" | "simulated",
        bounds: Bounds,
    ): Promise<{
        source: string;
        vehicles: unknown[];
        /** Code voor de app, die er zelf een tekst bij zoekt. */
        error?: "live-unconfigured" | "live-failed" | "no-timetable";
    }> => {
        if (mode === "live") {
            if (!liveVehicles)
                return {
                    source: "live",
                    vehicles: [],
                    error: "live-unconfigured",
                };
            try {
                const all = await liveVehicles();
                const routes = gtfs
                    ? await gtfs.routeInfo(gtfs.feedCodes()[0])
                    : null;
                // Voertuigen die al lang niets meldden staan er vaak nog in
                const fresh = Date.now() / 1000 - LIVE_MAX_AGE_S;
                const cy = (bounds.south + bounds.north) / 2;
                const cx = (bounds.west + bounds.east) / 2;
                const vehicles = all
                    .filter(
                        (v: LiveVehicle) =>
                            v.lat >= bounds.south &&
                            v.lat <= bounds.north &&
                            v.lon >= bounds.west &&
                            v.lon <= bounds.east &&
                            (v.timestamp === null || v.timestamp >= fresh),
                    )
                    // Bij te veel voertuigen die dichtbij het midden van de kaart houden
                    .sort(
                        (a, b) =>
                            Math.hypot(a.lat - cy, a.lon - cx) -
                            Math.hypot(b.lat - cy, b.lon - cx),
                    )
                    .slice(0, MAX_LIVE_VEHICLES)
                    .map((v) => {
                        const route = v.routeId
                            ? routes?.get(v.routeId)
                            : undefined;
                        return {
                            id: v.id,
                            lat: Math.round(v.lat * 1e5) / 1e5,
                            lon: Math.round(v.lon * 1e5) / 1e5,
                            bearing:
                                v.bearing === null
                                    ? null
                                    : Math.round(v.bearing),
                            kind: route?.kind ?? null,
                            line: route?.name ?? v.label,
                            next: null,
                            trip: v.tripId ? `live:${v.tripId}` : null,
                            end: null,
                            atStop: false,
                            at: v.timestamp,
                        };
                    });
                return { source: "live", vehicles };
            } catch (e) {
                console.error("Live voertuigposities:", e);
                return {
                    source: "live",
                    vehicles: [],
                    error: "live-failed",
                };
            }
        }
        const feed = await gtfs?.simulationFeed();
        if (!gtfs || !feed)
            return {
                source: "simulated",
                vehicles: [],
                error: "no-timetable",
            };
        const r = (n: number) => Math.round(n * 100) / 100;
        const key = [bounds.south, bounds.west, bounds.north, bounds.east]
            .map(r)
            .join(",");
        const hit = simCache.get(key);
        if (hit && Date.now() - hit.at < 5000)
            return hit.body as { source: string; vehicles: unknown[] };
        // Ruim ophalen en dan de voertuigen rond het midden van de kaart houden
        const cy = (bounds.south + bounds.north) / 2;
        const cx = (bounds.west + bounds.east) / 2;
        const vehicles = (
            (await gtfs.vehicles(feed, bounds, MAX_VEHICLES * 4)) ?? []
        )
            .sort(
                (a, b) =>
                    Math.hypot(a.lat - cy, a.lon - cx) -
                    Math.hypot(b.lat - cy, b.lon - cx),
            )
            .slice(0, MAX_VEHICLES);
        const body = { source: "simulated", vehicles };
        simCache.set(key, { at: Date.now(), body });
        while (simCache.size > 50)
            simCache.delete(simCache.keys().next().value!);
        return body;
    };

    const admin = createAdmin({
        getOverpassStatus: () => checkOverpass(overpassUrl),
        gtfs,
        getClientErrors: () =>
            [...clientErrors.values()].sort((a, b) => b.last - a.last),
        dataDir,
        store,
        password: adminPassword,
        backupKeep,
        onRestore,
        getContent: () => content,
        reloadContent,
        onGameDeleted: (code) => {
            for (const { ws } of sockets.get(code) ?? []) {
                ws.close(4404, "Spel verwijderd");
            }
            sockets.delete(code);
        },
    });

    // Live posities (alleen in het geheugen, nooit in de database) en alleen
    // naar teamgenoten. Oude posities tellen niet mee.
    const positions = new Map<
        string,
        Map<string, { lat: number; lng: number; at: number }>
    >();
    const sendPositions = (game: Game) => {
        const known = positions.get(game.code);
        const now = Date.now();
        for (const client of sockets.get(game.code) ?? []) {
            const me = game.players.find((p) => p.id === client.playerId);
            if (!me || client.ws.readyState !== WebSocket.OPEN) continue;
            const visible = visiblePositions(game, me.id, known, now);
            client.ws.send(
                JSON.stringify({ type: "positions", positions: visible }),
            );
        }
    };

    const readBody = (req: IncomingMessage, limit = MAX_BODY_BYTES) =>
        new Promise<any>((resolve, reject) => {
            let size = 0;
            const chunks: Buffer[] = [];
            req.on("data", (chunk: Buffer) => {
                size += chunk.length;
                if (size > limit) {
                    reject(new GameError("Verzoek te groot", 413));
                    req.destroy();
                } else chunks.push(chunk);
            });
            req.on("end", () => {
                if (!chunks.length) return resolve({});
                try {
                    resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
                } catch {
                    reject(new GameError("Geen geldige JSON"));
                }
            });
            req.on("error", reject);
        });

    /** Leest de ruwe body (een foto), met een harde grens op de grootte. */
    const readBinary = (req: IncomingMessage, max: number, video = false) =>
        new Promise<Buffer>((resolve, reject) => {
            const tooBig = () =>
                video
                    ? new GameError("Video is te groot (max {mb} MB)", 413, {
                          mb: MAX_VIDEO_BYTES / 1024 / 1024,
                      })
                    : new GameError("Foto is te groot (max 5 MB)", 413);
            const declared = Number(req.headers["content-length"]);
            if (declared > max) {
                req.resume();
                return reject(tooBig());
            }
            let size = 0;
            const chunks: Buffer[] = [];
            req.on("data", (chunk: Buffer) => {
                size += chunk.length;
                if (size > max) {
                    reject(tooBig());
                    req.destroy();
                } else chunks.push(chunk);
            });
            req.on("end", () => resolve(Buffer.concat(chunks)));
            req.on("error", reject);
        });

    const send = (res: ServerResponse, status: number, body: unknown) => {
        res.writeHead(status, {
            "Content-Type": "application/json",
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
        });
        res.end(JSON.stringify(body));
    };

    const loadGame = (rawCode: string) => {
        const game = store.getGame(normalizeCode(rawCode));
        if (!game) throw new GameError("Spel niet gevonden", 404);
        return game;
    };

    const authenticate = (game: Game, token: string | null | undefined) => {
        const playerId = token ? store.findSession(game.code, token) : null;
        if (!playerId || !game.players.some((p) => p.id === playerId)) {
            throw new GameError("Je zit niet (meer) in dit spel", 401);
        }
        return playerId;
    };

    const groupName = z
        .string()
        .trim()
        .min(1, "Geef de speelgroep een naam")
        .max(40, "Naam van de speelgroep is te lang");
    const MAX_GROUPS = 500;

    const loadGroup = (rawCode: unknown) => {
        const group = store.getGroup(normalizeGroupCode(rawCode));
        if (!group) throw new GameError("Speelgroep niet gevonden", 404);
        return group;
    };

    /** Koppelt een spel aan een groep (of los) en bewaart zijn rondes daar. */
    const linkGroup = (game: Game, groupCode: string | null): Game => {
        const next = {
            ...game,
            groupCode,
            version: game.version + 1,
            updatedAt: Date.now(),
        };
        store.syncGroupResults(next, resultsOf(next));
        return next;
    };

    const bearer = (req: IncomingMessage) =>
        req.headers.authorization?.match(/^Bearer (.+)$/)?.[1];

    const route = async (req: IncomingMessage, res: ServerResponse) => {
        const url = new URL(req.url ?? "/", "http://localhost");
        const path = url.pathname.replace(/\/+$/, "");
        const method = req.method ?? "GET";

        if (path === "/healthcheck") {
            res.writeHead(200, { "Content-Type": "text/plain" });
            return res.end("ok\n");
        }
        if (path === "/api/content" && method === "GET") {
            return send(
                res,
                200,
                summarizeContent(
                    content,
                    pickLang(req.headers["accept-language"]),
                ),
            );
        }
        if (
            path === "/api/tiles/map.pmtiles" &&
            (method === "GET" || method === "HEAD")
        ) {
            return serveTiles(dataDir, req, res);
        }
        const adminAnswer = await admin.handle(req, path, method, (limit) =>
            readBody(req, limit),
        );
        if (adminAnswer) return send(res, adminAnswer.status, adminAnswer.body);
        if (path === "/api/client-errors" && method === "POST") {
            recordClientError(req, await readBody(req));
            return send(res, 202, { ok: true });
        }
        if (path === "/api/push/key" && method === "GET") {
            return send(res, 200, { key: push.publicKey });
        }
        if (path === "/api/groups" && method === "POST") {
            limited(createGameLimiter, req);
            const { name } = await readBody(req);
            if (store.listGroups().length >= MAX_GROUPS) {
                throw new GameError("Te veel speelgroepen");
            }
            let code = newGroupCode();
            while (store.getGroup(code)) code = newGroupCode();
            const group = {
                code,
                name: groupName.parse(name),
                createdAt: Date.now(),
            };
            store.createGroup(group);
            return send(res, 201, { group });
        }
        const groupMatch = path.match(/^\/api\/groups\/([^/]+)$/);
        if (groupMatch && method === "GET") {
            const group = loadGroup(groupMatch[1]);
            return send(
                res,
                200,
                computeStanding(group, store.groupResults(group.code)),
            );
        }
        if (path === "/api/games" && method === "POST") {
            limited(createGameLimiter, req);
            const { name, groupCode } = await readBody(req);
            const group = groupCode ? loadGroup(groupCode) : null;
            // Nieuw spel = laatste versie van de bestanden
            await reloadContent();
            let created = createGame(String(name ?? ""));
            while (store.hasGame(created.game.code)) {
                created = createGame(String(name ?? ""));
            }
            if (group) created.game.groupCode = group.code;
            store.saveGame(created.game);
            const token = store.createSession(
                created.game.code,
                created.player.id,
            );
            return send(res, 201, {
                token,
                playerId: created.player.id,
                game: viewFor(created.game, created.player.id),
            });
        }

        const match = path.match(
            /^\/api\/games\/([^/]+)(?:\/(join|actions|push|position|feedback|vehicles|reachable|group|photos(?:\/[a-f0-9]+)?))?$/,
        );
        if (match) {
            const [, code, sub] = match;
            if (sub?.startsWith("photos")) {
                const game = loadGame(code);
                const playerId = authenticate(game, bearer(req));
                const photoId = sub.split("/")[1];
                if (
                    method === "POST" &&
                    !photoId &&
                    url.searchParams.has("curse")
                ) {
                    // Bewijs bij de casting cost van een curse (foto of video)
                    const curseId = String(url.searchParams.get("curse"));
                    // Zoekers: bewijs bij het voltooien van een curse-opdracht
                    const claim = url.searchParams.get("claim") === "1";
                    const apply = (g: Game, proof: CurseProof) =>
                        claim
                            ? claimCurseDone(g, playerId, curseId, proof.file)
                            : payCurse(g, playerId, curseId, proof);
                    const rollParam = url.searchParams.get("roll");
                    const roll =
                        rollParam === null ? undefined : Number(rollParam);
                    const type = String(req.headers["content-type"] ?? "")
                        .split(";")[0]
                        .trim()
                        .toLowerCase();
                    const check = PHOTO_TYPES[type];
                    if (!check) {
                        throw new GameError(
                            "Alleen jpeg, png, webp, mp4, mov of webm is toegestaan",
                            415,
                        );
                    }
                    const video = type.startsWith("video/");
                    const id = randomBytes(12).toString("hex");
                    const proof = { file: { id, type }, roll };
                    apply(game, proof);
                    const bytes = await readBinary(
                        req,
                        video ? MAX_VIDEO_BYTES : MAX_PHOTO_BYTES,
                        video,
                    );
                    if (!bytes.length || !check(bytes)) {
                        throw new GameError("Dit is geen geldig bestand");
                    }
                    const fresh = loadGame(code);
                    const next = apply(fresh, proof);
                    const dir = join(store.photosDir, game.code);
                    await mkdir(dir, { recursive: true });
                    await writeFile(join(dir, id), bytes);
                    store.saveGame(next);
                    broadcast(next);
                    for (const note of gameEvents(fresh, next)) {
                        notify(next, note, playerId);
                    }
                    return send(res, 200, { game: viewFor(next, playerId) });
                }
                if (method === "POST" && !photoId) {
                    const key = Number(url.searchParams.get("key"));
                    const type = String(req.headers["content-type"] ?? "")
                        .split(";")[0]
                        .trim()
                        .toLowerCase();
                    const check = PHOTO_TYPES[type];
                    if (!check) {
                        throw new GameError(
                            "Alleen jpeg, png, webp, mp4, mov of webm is toegestaan",
                            415,
                        );
                    }
                    const video = type.startsWith("video/");
                    if (!Number.isInteger(key)) {
                        throw new GameError("Vraag ontbreekt");
                    }
                    // Eerst de regels (verstopteam, open foto-vraag), dan pas lezen.
                    const id = randomBytes(12).toString("hex");
                    answerPhoto(game, playerId, key, { id, type });
                    const bytes = await readBinary(
                        req,
                        video ? MAX_VIDEO_BYTES : MAX_PHOTO_BYTES,
                        video,
                    );
                    if (!bytes.length || !check(bytes)) {
                        throw new GameError("Dit is geen geldige foto");
                    }
                    // Opnieuw laden: de stand kan tijdens het uploaden veranderd zijn.
                    const fresh = loadGame(code);
                    const next = answerPhoto(fresh, playerId, key, {
                        id,
                        type,
                    });
                    const dir = join(store.photosDir, game.code);
                    await mkdir(dir, { recursive: true });
                    await writeFile(join(dir, id), bytes);
                    store.saveGame(next);
                    broadcast(next);
                    for (const note of gameEvents(fresh, next)) {
                        notify(next, note, playerId);
                    }
                    return send(res, 200, { game: viewFor(next, playerId) });
                }
                if (method === "GET" && photoId) {
                    const photo =
                        [
                            ...(game.round?.asked ?? []),
                            ...game.results.flatMap((r) => r.asked),
                        ]
                            .flatMap((q) => [
                                ...(q.photo ? [q.photo] : []),
                                ...(q.photos ?? []),
                                ...(q.photoParts ?? []),
                            ])
                            .find((p) => p.id === photoId) ??
                        game.round?.curses.find(
                            (c) => c.cost?.file?.id === photoId,
                        )?.cost?.file ??
                        game.round?.curses.find(
                            (c) => c.completionClaim?.file?.id === photoId,
                        )?.completionClaim?.file;
                    if (!photo) throw new GameError("Foto niet gevonden", 404);
                    let bytes: Buffer;
                    try {
                        bytes = await readFile(
                            join(store.photosDir, game.code, photoId),
                        );
                    } catch {
                        throw new GameError("Foto is al opgeruimd", 404);
                    }
                    res.writeHead(200, {
                        "Content-Type": photo.type,
                        "Content-Length": bytes.length,
                        "Cache-Control": "private, max-age=3600",
                        "X-Content-Type-Options": "nosniff",
                    });
                    return res.end(bytes);
                }
                throw new GameError("Niet gevonden", 404);
            }
            if (sub === "join" && method === "POST") {
                limited(joinLimiter, req);
                const { name } = await readBody(req);
                const result = addPlayer(loadGame(code), String(name ?? ""));
                store.saveGame(result.game);
                const token = store.createSession(
                    result.game.code,
                    result.player.id,
                );
                broadcast(result.game);
                return send(res, 201, {
                    token,
                    playerId: result.player.id,
                    game: viewFor(result.game, result.player.id),
                });
            }
            if (!sub && method === "GET") {
                const game = loadGame(code);
                const playerId = authenticate(game, bearer(req));
                return send(res, 200, {
                    playerId,
                    game: viewFor(game, playerId),
                });
            }
            if (sub === "push" && (method === "POST" || method === "DELETE")) {
                const game = loadGame(code);
                const playerId = authenticate(game, bearer(req));
                const { subscription, endpoint, lang } = await readBody(req);
                if (method === "DELETE") {
                    if (typeof endpoint === "string") {
                        store.deletePushSubscription(endpoint);
                    }
                    return send(res, 200, { ok: true });
                }
                if (
                    typeof subscription?.endpoint !== "string" ||
                    !/^https:\/\//.test(subscription.endpoint) ||
                    typeof subscription?.keys?.p256dh !== "string" ||
                    typeof subscription?.keys?.auth !== "string"
                ) {
                    throw new GameError("Ongeldige aanmelding voor meldingen");
                }
                store.savePushSubscription(
                    game.code,
                    playerId,
                    {
                        endpoint: subscription.endpoint,
                        keys: {
                            p256dh: subscription.keys.p256dh,
                            auth: subscription.keys.auth,
                        },
                    } as any,
                    lang === "nl" ? "nl" : "en",
                );
                return send(res, 200, { ok: true });
            }
            if (sub === "vehicles" && method === "GET") {
                const game = loadGame(code);
                authenticate(game, bearer(req));
                const mode = game.options.vehicles;
                const tripId = url.searchParams.get("trip");
                if (tripId !== null) {
                    // Route van één gesimuleerd voertuig
                    const feed = await gtfs?.simulationFeed();
                    if (mode === "off" || !gtfs || !feed)
                        throw new GameError("Onbekend voertuig", 404);
                    const detail = await gtfs.trip(feed, tripId);
                    if (!detail) throw new GameError("Onbekend voertuig", 404);
                    return send(res, 200, detail);
                }
                if (mode === "off")
                    return send(res, 200, { source: "off", vehicles: [] });
                const parts = String(url.searchParams.get("bbox") ?? "")
                    .split(",")
                    .map(Number);
                const [south, west, north, east] = parts;
                if (
                    parts.length !== 4 ||
                    !parts.every(Number.isFinite) ||
                    south >= north ||
                    west >= east ||
                    Math.abs(south) > 90 ||
                    Math.abs(north) > 90 ||
                    Math.abs(west) > 180 ||
                    Math.abs(east) > 180
                )
                    throw new GameError("Ongeldig kaartgebied");
                return send(
                    res,
                    200,
                    await vehiclesFor(mode, { south, west, north, east }),
                );
            }
            if (sub === "reachable" && method === "GET") {
                const game = loadGame(code);
                const playerId = authenticate(game, bearer(req));
                const me = game.players.find((p) => p.id === playerId);
                if (!game.round || me?.teamId !== game.round.hiderTeamId)
                    throw new GameError("Alleen het verstopteam kan dit", 403);
                const reach = await reachableStops(game);
                return send(
                    res,
                    200,
                    reach
                        ? {
                              on: true,
                              from: reach.from,
                              minutes: Math.round(reach.minutes),
                              stops: reach.stops.map((s) => ({
                                  name: s.name,
                                  lat: s.lat,
                                  lng: s.lon,
                                  minutes: s.minutes,
                              })),
                          }
                        : { on: false, stops: [] },
                );
            }
            if (sub === "feedback" && method === "POST") {
                const game = loadGame(code);
                const playerId = authenticate(game, bearer(req));
                const { round, rating, text } = await readBody(req);
                const me = game.players.find((p) => p.id === playerId)!;
                const ended =
                    game.round && game.round.endedAt !== null
                        ? [game.round.number]
                        : [];
                const rounds = [...game.results.map((r) => r.number), ...ended];
                const loose = round === null || round === undefined;
                if (!loose && !rounds.includes(round)) {
                    throw new GameError("Deze ronde is nog niet afgelopen");
                }
                const note = String(text ?? "").trim();
                if (loose && !note) {
                    throw new GameError("Schrijf eerst je feedback");
                }
                if (
                    !(loose && (rating === null || rating === undefined)) &&
                    (!Number.isInteger(rating) || rating < 1 || rating > 5)
                ) {
                    throw new GameError("Kies een waardering van 1 tot 5");
                }
                if (note.length > 2000) {
                    throw new GameError("Je feedback is te lang");
                }
                const hiderTeamId =
                    game.results.find((r) => r.number === round)?.hiderTeamId ??
                    game.round?.hiderTeamId;
                const saved = store.saveFeedback({
                    gameCode: game.code,
                    round: loose ? null : round,
                    playerId,
                    playerName: me.name,
                    teamName:
                        game.teams.find((t) => t.id === me.teamId)?.name ??
                        null,
                    role: !me.teamId
                        ? "none"
                        : me.teamId === hiderTeamId
                          ? "hider"
                          : "seeker",
                    rating: loose && rating == null ? null : rating,
                    text: note,
                    createdAt: Date.now(),
                });
                if (!saved) {
                    throw new GameError("Je hebt al veel feedback gestuurd");
                }
                return send(res, 200, { ok: true });
            }
            if (sub === "position" && method === "POST") {
                const game = loadGame(code);
                const playerId = authenticate(game, bearer(req));
                const { lat, lng } = await readBody(req);
                // Zoekers sturen hun positie ook zonder delen: de server gebruikt
                // die voor de endgame en toont hem aan het verstopteam.
                const me = game.players.find((p) => p.id === playerId);
                const seeking =
                    !!game.round &&
                    game.round.endedAt === null &&
                    isSeeking(game.round, Date.now()) &&
                    !!me?.teamId &&
                    me.teamId !== game.round.hiderTeamId;
                if (
                    game.status !== "playing" ||
                    !(game.options.shareLocations || seeking)
                ) {
                    throw new GameError("Posities delen staat uit", 409);
                }
                if (
                    typeof lat !== "number" ||
                    typeof lng !== "number" ||
                    Math.abs(lat) > 90 ||
                    Math.abs(lng) > 180
                ) {
                    throw new GameError("Ongeldige positie");
                }
                if (!positions.has(game.code)) {
                    positions.set(game.code, new Map());
                }
                const known = positions.get(game.code)!;
                known.set(
                    playerId,
                    withSpeed(known.get(playerId), {
                        lat,
                        lng,
                        at: Date.now(),
                    }),
                );
                sendPositions(game);
                // Endgame: een zoeker komt het verstopgebied in of uit.
                const afterEndgame = seeking
                    ? updateEndgame(game, positions.get(game.code), Date.now())
                    : null;
                // Time traps: een zoeker komt langs een halte met een val.
                const afterTraps = seeking
                    ? updateTimeTraps(
                          afterEndgame ?? game,
                          positions.get(game.code),
                          Date.now(),
                      )
                    : null;
                const changed = afterTraps ?? afterEndgame;
                if (changed) {
                    store.saveGame(changed);
                    broadcast(changed);
                }
                return send(res, 200, { ok: true });
            }
            if (sub === "group" && method === "POST") {
                const game = loadGame(code);
                const playerId = authenticate(game, bearer(req));
                if (playerId !== game.hostId) {
                    throw new GameError("Alleen de spelleider kan dit", 403);
                }
                const { groupCode } = await readBody(req);
                const group = groupCode ? loadGroup(groupCode) : null;
                const next = linkGroup(game, group?.code ?? null);
                store.saveGame(next);
                broadcast(next);
                return send(res, 200, {
                    game: viewFor(next, playerId),
                    group,
                });
            }
            if (sub === "actions" && method === "POST") {
                const game = loadGame(code);
                const playerId = authenticate(game, bearer(req));
                const { action } = await readBody(req);
                // Bij de start gelden de nieuwste kaarten en regels.
                if (action?.type === "start") await reloadContent();
                // Verstoppen volgens de dienstregeling: alleen op een halte die je haalt.
                if (action?.type === "set-hider-stop") {
                    const reach = await reachableStops(game);
                    if (
                        reach &&
                        !isReachable(reach.stops, {
                            lat: Number(action.lat),
                            lng: Number(action.lng),
                        })
                    ) {
                        throw new GameError(
                            "Deze halte haal je volgens de dienstregeling niet op tijd ({minutes} minuten vanaf je startplek). Kies een halte die je wel kunt bereiken.",
                            409,
                            { minutes: Math.round(reach.minutes) },
                        );
                    }
                }
                const next = applyAction(game, playerId, action, { content });
                for (const p of game.players) {
                    if (!next.players.some((q) => q.id === p.id)) {
                        store.deleteSessions(game.code, p.id);
                    }
                }
                store.saveGame(next);
                // Na het spel horen de foto's weg.
                if (game.status === "playing" && next.status !== "playing") {
                    store.deletePhotos(next.code);
                }
                // Nieuwe rondes ook bij de groep bewaren (blijven bestaan na
                // opruimen of opnieuw starten van het spel).
                if (next.groupCode && next.results.length) {
                    store.syncGroupResults(next, resultsOf(next));
                }
                broadcast(next);
                // Endgame opnieuw bekijken (bijv. na het vastzetten van de halte).
                const withEndgame = updateEndgame(
                    next,
                    positions.get(next.code),
                    Date.now(),
                );
                if (withEndgame) {
                    store.saveGame(withEndgame);
                    broadcast(withEndgame);
                }
                // Een nieuwe time trap kan al afgaan als een zoeker er staat.
                const withTraps = updateTimeTraps(
                    withEndgame ?? next,
                    positions.get(next.code),
                    Date.now(),
                );
                if (withTraps) {
                    store.saveGame(withTraps);
                    broadcast(withTraps);
                }
                // Delen uitgezet of spel gestopt: posities vergeten (de ronde
                // heeft ze voor de endgame nodig zolang er gezocht wordt).
                if (next.status !== "playing") {
                    positions.delete(next.code);
                }
                // Opnieuw versturen: delen uitgezet, of een ronde begon/eindigde
                // (verstoppers zien de zoekers alleen tijdens hun ronde).
                sendPositions(next);
                for (const note of gameEvents(game, next)) {
                    notify(next, note, playerId);
                }
                return send(res, 200, { game: viewFor(next, playerId) });
            }
        }
        throw new GameError("Niet gevonden", 404);
    };

    const http = createHttpServer((req, res) => {
        route(req, res).catch((error) => {
            const lang = pickLang(req.headers["accept-language"]);
            if (error instanceof GameError) {
                return send(res, error.status, { error: error.text(lang) });
            }
            if (error?.name === "ZodError") {
                const issue = error.issues?.[0];
                return send(res, 400, {
                    error: (issue
                        ? describeIssue(issue)
                        : both("Ongeldige invoer"))[lang],
                });
            }
            console.error(error);
            send(res, 500, { error: translate("Serverfout", lang) });
        });
    });

    const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
    http.on("upgrade", (req, socket, head) => {
        const url = new URL(req.url ?? "/", "http://localhost");
        const match = url.pathname.match(/^\/api\/games\/([^/]+)\/ws$/);
        let game: Game;
        let playerId: string;
        try {
            if (!match) throw new GameError("Niet gevonden", 404);
            game = loadGame(match[1]);
            playerId = authenticate(game, url.searchParams.get("token"));
        } catch (error: any) {
            const status = error instanceof GameError ? error.status : 500;
            socket.end(`HTTP/1.1 ${status} Error\r\nConnection: close\r\n\r\n`);
            return;
        }
        wss.handleUpgrade(req, socket, head, (ws) => {
            const client = { ws, playerId };
            if (!sockets.has(game.code)) sockets.set(game.code, new Set());
            sockets.get(game.code)!.add(client);
            const latest = store.getGame(game.code) ?? game;
            ws.send(
                JSON.stringify({
                    type: "state",
                    game: viewFor(latest, playerId),
                }),
            );
            // Posities van teamgenoten meteen meesturen
            if (positions.has(latest.code)) sendPositions(latest);
            // Houd de verbinding open achter proxies
            // Levensteken: houdt proxies open en laat de telefoon een dode
            // verbinding herkennen; meteen ook de servertijd voor de klokken.
            const ping = setInterval(() => {
                ws.ping();
                if (ws.readyState === WebSocket.OPEN) {
                    ws.send(
                        JSON.stringify({ type: "ping", serverNow: Date.now() }),
                    );
                }
            }, 25_000);
            ws.on("close", () => {
                clearInterval(ping);
                sockets.get(game.code)?.delete(client);
            });
            ws.on("error", () => ws.close());
        });
    });

    // Klokken die aflopen: elke 15 s kijken, elke melding maar één keer.
    const sentTimers = new Set<string>();
    const timers = setInterval(() => {
        const now = Date.now();
        for (const game of store.playingGames()) {
            try {
                for (const event of timerEvents(game, now)) {
                    if (sentTimers.has(event.key)) continue;
                    sentTimers.add(event.key);
                    notify(game, event);
                }
            } catch (error) {
                // Eén kapot spel mag de server niet laten vallen.
                console.warn(`Klokken van ${game.code}:`, error);
            }
        }
        if (sentTimers.size > 10_000) sentTimers.clear();
    }, 15_000);

    const purgeAll = () => {
        store.purgeIdle();
        store.purgeSessions();
    };
    const purge = setInterval(purgeAll, 60 * 60 * 1000);
    purgeAll();

    const stopBackups =
        backupHour !== undefined && backupKeep > 0
            ? scheduleBackups({
                  dataDir,
                  store,
                  keep: backupKeep,
                  hour: backupHour,
              })
            : () => {};

    return {
        http,
        store,
        close: async () => {
            stopBackups();
            clearInterval(purge);
            clearInterval(timers);
            for (const set of sockets.values()) {
                for (const { ws } of set) ws.terminate();
            }
            alerter.stop();
            wss.close();
            await new Promise<void>((resolve) => http.close(() => resolve()));
            store.close();
        },
    };
};
