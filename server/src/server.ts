// HTTP-API en live verbinding (WebSocket) van de spelserver.
//
//   GET  /healthcheck
//   GET  /api/content                 samenvatting kaarten/regels (zonder teksten)
//   POST /api/content/reload          bestanden opnieuw inlezen (beheer of lokaal)
//   *    /api/admin/...                beheer, zie admin.ts (X-Admin-Password)
//   POST /api/games            {name} nieuw spel; jij bent spelleider
//   POST /api/games/:code/join {name} meedoen
//   GET  /api/games/:code             stand (Authorization: Bearer <token>)
//   POST /api/games/:code/actions {action}
//   POST /api/games/:code/photos?key=N  foto als antwoord op een foto-vraag
//        (alleen het verstopteam; body = het plaatje, max 5 MB, jpeg/png/webp)
//   GET  /api/games/:code/photos/:id    foto van een beantwoorde foto-vraag
//   WS   /api/games/:code/ws?token=   stand bij elke wijziging
import {
    createServer as createHttpServer,
    type IncomingMessage,
    type ServerResponse,
} from "node:http";

import { randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { WebSocket, WebSocketServer } from "ws";

import { createAdmin } from "./admin.ts";
import { scheduleBackups } from "./backup.ts";
import { checkOverpass, createAlerter } from "./monitor.ts";
import { createPush, gameEvents, type Note, timerEvents } from "./notify.ts";
import { type Content, loadContent, summarizeContent } from "./content.ts";
import {
    addPlayer,
    answerPhoto,
    applyAction,
    createGame,
    type Game,
    GameError,
    normalizeCode,
    viewFor,
} from "./game.ts";
import { Store } from "./store.ts";

const MAX_BODY_BYTES = 2_000_000;
/** Maximale grootte van een foto (foto-vragen). */
export const MAX_PHOTO_BYTES = 5 * 1024 * 1024;

/** Toegestane soorten foto, met de eerste bytes waaraan je ze herkent. */
const PHOTO_TYPES: Record<string, (b: Buffer) => boolean> = {
    "image/jpeg": (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
    "image/png": (b) =>
        b.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")),
    "image/webp": (b) =>
        b.subarray(0, 4).toString("latin1") === "RIFF" &&
        b.subarray(8, 12).toString("latin1") === "WEBP",
};

export type ServerOptions = {
    dataDir: string;
    adminPassword?: string;
    /** Contact voor de pushdiensten: https://jouw-domein of mailto:... */
    pushSubject?: string;
    /** Aantal back-ups dat bewaard blijft (0 = geen automatische back-ups). */
    backupKeep?: number;
    /** Uur van de dag (0-23, servertijd) voor de dagelijkse back-up; leeg = geen. */
    backupHour?: number;
    /** Adres van de eigen Overpass-server, voor de status op de beheerpagina. */
    overpassUrl?: string;
    /** Webhook voor meldingen bij nieuwe fouten van telefoons. */
    alertWebhookUrl?: string;
};

export const createServer = async ({
    dataDir,
    adminPassword,
    pushSubject,
    backupKeep = 7,
    backupHour,
    overpassUrl,
    alertWebhookUrl,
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

    const recordClientError = (req: IncomingMessage, body: any) => {
        const address = String(
            req.headers["x-forwarded-for"] ?? req.socket.remoteAddress ?? "",
        ).split(",")[0];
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

    const admin = createAdmin({
        getOverpassStatus: () => checkOverpass(overpassUrl),
        getClientErrors: () =>
            [...clientErrors.values()].sort((a, b) => b.last - a.last),
        dataDir,
        store,
        password: adminPassword,
        backupKeep,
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
    const POSITION_MAX_AGE = 5 * 60_000;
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
            const visible =
                game.options.shareLocations && me.teamId
                    ? game.players
                          .filter(
                              (p) => p.teamId === me.teamId && p.id !== me.id,
                          )
                          .map((p) => ({ playerId: p.id, ...known?.get(p.id) }))
                          .filter(
                              (p): p is typeof p & { at: number } =>
                                  typeof p.at === "number" &&
                                  now - p.at < POSITION_MAX_AGE,
                          )
                    : [];
            client.ws.send(
                JSON.stringify({ type: "positions", positions: visible }),
            );
        }
    };

    const readBody = (req: IncomingMessage) =>
        new Promise<any>((resolve, reject) => {
            let size = 0;
            const chunks: Buffer[] = [];
            req.on("data", (chunk: Buffer) => {
                size += chunk.length;
                if (size > MAX_BODY_BYTES) {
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
    const readBinary = (req: IncomingMessage, max: number) =>
        new Promise<Buffer>((resolve, reject) => {
            const declared = Number(req.headers["content-length"]);
            if (declared > max) {
                req.resume();
                return reject(
                    new GameError("Foto is te groot (max 5 MB)", 413),
                );
            }
            let size = 0;
            const chunks: Buffer[] = [];
            req.on("data", (chunk: Buffer) => {
                size += chunk.length;
                if (size > max) {
                    reject(new GameError("Foto is te groot (max 5 MB)", 413));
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
            return send(res, 200, summarizeContent(content));
        }
        const adminAnswer = await admin.handle(req, path, method, () =>
            readBody(req),
        );
        if (adminAnswer) return send(res, adminAnswer.status, adminAnswer.body);
        if (path === "/api/client-errors" && method === "POST") {
            recordClientError(req, await readBody(req));
            return send(res, 202, { ok: true });
        }
        if (path === "/api/push/key" && method === "GET") {
            return send(res, 200, { key: push.publicKey });
        }
        if (path === "/api/games" && method === "POST") {
            const { name } = await readBody(req);
            // Nieuw spel = laatste versie van de bestanden
            await reloadContent();
            let created = createGame(String(name ?? ""));
            while (store.hasGame(created.game.code)) {
                created = createGame(String(name ?? ""));
            }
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
            /^\/api\/games\/([^/]+)(?:\/(join|actions|push|position|photos(?:\/[a-f0-9]+)?))?$/,
        );
        if (match) {
            const [, code, sub] = match;
            if (sub?.startsWith("photos")) {
                const game = loadGame(code);
                const playerId = authenticate(game, bearer(req));
                const photoId = sub.split("/")[1];
                if (method === "POST" && !photoId) {
                    const key = Number(url.searchParams.get("key"));
                    const type = String(req.headers["content-type"] ?? "")
                        .split(";")[0]
                        .trim()
                        .toLowerCase();
                    const check = PHOTO_TYPES[type];
                    if (!check) {
                        throw new GameError(
                            "Alleen jpeg, png of webp is toegestaan",
                            415,
                        );
                    }
                    if (!Number.isInteger(key)) {
                        throw new GameError("Vraag ontbreekt");
                    }
                    // Eerst de regels (verstopteam, open foto-vraag), dan pas lezen.
                    const id = randomBytes(12).toString("hex");
                    answerPhoto(game, playerId, key, { id, type });
                    const bytes = await readBinary(req, MAX_PHOTO_BYTES);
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
                    const photo = [
                        ...(game.round?.asked ?? []),
                        ...game.results.flatMap((r) => r.asked),
                    ].find((q) => q.photo?.id === photoId)?.photo;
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
            if (sub === "position" && method === "POST") {
                const game = loadGame(code);
                const playerId = authenticate(game, bearer(req));
                const { lat, lng } = await readBody(req);
                if (!game.options.shareLocations || game.status !== "playing") {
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
                positions
                    .get(game.code)!
                    .set(playerId, { lat, lng, at: Date.now() });
                sendPositions(game);
                return send(res, 200, { ok: true });
            }
            if (sub === "actions" && method === "POST") {
                const game = loadGame(code);
                const playerId = authenticate(game, bearer(req));
                const { action } = await readBody(req);
                // Bij de start gelden de nieuwste kaarten en regels.
                if (action?.type === "start") await reloadContent();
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
                broadcast(next);
                // Delen uitgezet of spel gestopt: posities vergeten.
                if (!next.options.shareLocations || next.status !== "playing") {
                    if (positions.delete(next.code)) sendPositions(next);
                }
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
            if (error instanceof GameError) {
                return send(res, error.status, { error: error.message });
            }
            if (error?.name === "ZodError") {
                return send(res, 400, {
                    error: error.issues?.[0]?.message ?? "Ongeldige invoer",
                });
            }
            console.error(error);
            send(res, 500, { error: "Serverfout" });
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

    const purge = setInterval(() => store.purgeIdle(), 60 * 60 * 1000);
    store.purgeIdle();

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
