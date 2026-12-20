// Beheer: kaarten en regels bewerken, spellen bekijken en opruimen.
// Alleen met het wachtwoord uit ADMIN_PASSWORD; zonder dat staat beheer uit.
import { createHash, timingSafeEqual } from "node:crypto";
import {
    copyFile,
    mkdir,
    readdir,
    readFile,
    rename,
    rm,
    writeFile,
} from "node:fs/promises";
import type { IncomingMessage } from "node:http";
import { join } from "node:path";

import {
    CARDS_FILE,
    checkFileText,
    type Content,
    RULES_FILE,
    summarizeContent,
} from "./content.ts";
import {
    createBackup,
    type BackupData,
    listBackups,
    parseBackup,
    pruneBackups,
    readBackup,
    verifyBackup,
} from "./backup.ts";
import { GameError } from "./errors.ts";
import { pickLang } from "./i18n.ts";
import type { Game } from "./game.ts";
import type { Gtfs } from "./gtfs.ts";
import type { Store } from "./store.ts";

const FILES = [CARDS_FILE, RULES_FILE] as const;
type ContentFile = (typeof FILES)[number];
const EXAMPLES_DIR = join(import.meta.dirname, "../examples");
const BACKUPS_KEPT = 10;
/** Een geüploade back-up mag groter zijn dan gewone verzoeken. */
const RESTORE_MAX_BYTES = 200_000_000;

/** Een zone met veel punten (getekende of geplakte polygoon). */
const ANALYZE_MAX_BYTES = 5_000_000;

/** Na zoveel foute wachtwoorden per adres een tijd niet meer proberen. */
const MAX_FAILURES = 10;
const LOCKOUT_MS = 15 * 60 * 1000;

const digest = (value: string) => createHash("sha256").update(value).digest();

export type AdminOptions = {
    dataDir: string;
    store: Store;
    password: string | undefined;
    getContent: () => Content;
    reloadContent: () => Promise<Content>;
    onGameDeleted: (code: string) => void;
    getClientErrors?: () => unknown[];
    /** Aantal automatische back-ups dat bewaard blijft. */
    backupKeep?: number;
    /** Zet een gecontroleerde back-up terug; de server start daarna opnieuw. */
    onRestore?: (data: BackupData) => void | Promise<void>;
    getOverpassStatus?: () => Promise<unknown>;
    /** Dienstregeling (GTFS) voor de zoneplanner; zonder dit zijn die routes uit. */
    gtfs?: Gtfs;
};

export const createAdmin = ({
    dataDir,
    store,
    password,
    getContent,
    reloadContent,
    onGameDeleted,
    getClientErrors = () => [],
    backupKeep = 7,
    onRestore,
    getOverpassStatus = async () => null,
    gtfs,
}: AdminOptions) => {
    const failures = new Map<string, { count: number; until: number }>();

    const clientAddress = (req: IncomingMessage) =>
        String(req.headers["x-forwarded-for"] ?? req.socket.remoteAddress ?? "")
            .split(",")[0]
            .trim();

    /** Gooit een fout als het wachtwoord ontbreekt of niet klopt. */
    const requireAdmin = (req: IncomingMessage) => {
        if (!password) {
            throw new GameError(
                "Beheer staat uit: zet ADMIN_PASSWORD voor de server",
                403,
            );
        }
        const address = clientAddress(req);
        const record = failures.get(address);
        if (
            record &&
            record.count >= MAX_FAILURES &&
            Date.now() < record.until
        ) {
            throw new GameError(
                "Te vaak een fout wachtwoord; probeer het later",
                429,
            );
        }
        const given = String(req.headers["x-admin-password"] ?? "");
        if (!timingSafeEqual(digest(given), digest(password))) {
            const count = (record?.count ?? 0) + 1;
            failures.set(address, { count, until: Date.now() + LOCKOUT_MS });
            throw new GameError("Fout wachtwoord", 401);
        }
        failures.delete(address);
    };

    /** Mag herladen: met wachtwoord, of vanaf de server zelf. */
    const isLocal = (req: IncomingMessage) =>
        !req.headers["x-forwarded-for"] &&
        ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(
            req.socket.remoteAddress ?? "",
        );

    const readText = async (dir: string, file: string) => {
        try {
            return await readFile(join(dir, file), "utf8");
        } catch (e: any) {
            if (e?.code === "ENOENT") return null;
            throw e;
        }
    };

    const fileName = (name: string): ContentFile => {
        if (!(FILES as readonly string[]).includes(name)) {
            throw new GameError("Onbekend bestand", 404);
        }
        return name as ContentFile;
    };

    /** Oude versie bewaren in backups/, de laatste BACKUPS_KEPT per bestand. */
    const backup = async (file: ContentFile) => {
        const dir = join(dataDir, "backups");
        await mkdir(dir, { recursive: true });
        const stamp = new Date().toISOString().replace(/[:.]/g, "-");
        try {
            await copyFile(join(dataDir, file), join(dir, `${file}.${stamp}`));
        } catch (e: any) {
            if (e?.code !== "ENOENT") throw e;
        }
        const old = (await readdir(dir))
            .filter((name) => name.startsWith(`${file}.`))
            .sort()
            .slice(0, -BACKUPS_KEPT);
        await Promise.all(old.map((name) => rm(join(dir, name))));
    };

    const gameSummary = (game: Game) => ({
        code: game.code,
        status: game.status,
        createdAt: game.createdAt,
        updatedAt: game.updatedAt,
        players: game.players.length,
        teams: game.teams.length,
        host: game.players.find((p) => p.id === game.hostId)?.name ?? null,
        round: game.round?.number ?? null,
        size: game.size ?? null,
        groupCode: game.groupCode,
    });

    /**
     * Beheerroutes. Geeft het antwoord terug, of undefined als het pad
     * geen beheerpad is.
     */
    const handle = async (
        req: IncomingMessage,
        path: string,
        method: string,
        body: (limit?: number) => Promise<any>,
    ): Promise<{ status: number; body: unknown } | undefined> => {
        if (path === "/api/content/reload" && method === "POST") {
            if (!isLocal(req)) requireAdmin(req);
            return {
                status: 200,
                body: summarizeContent(
                    await reloadContent(),
                    pickLang(req.headers["accept-language"]),
                ),
            };
        }
        if (!path.startsWith("/api/admin")) return undefined;
        requireAdmin(req);

        if (path === "/api/admin/status" && method === "GET") {
            return {
                status: 200,
                body: {
                    content: summarizeContent(
                        getContent(),
                        pickLang(req.headers["accept-language"]),
                    ),
                    games: store.listGames().map(gameSummary),
                    groups: store.listGroups(),
                    clientErrors: getClientErrors(),
                    overpass: await getOverpassStatus(),
                },
            };
        }

        const file = path.match(/^\/api\/admin\/(files|examples)\/([^/]+)$/);
        if (file && method === "GET") {
            const name = fileName(file[2]);
            const dir = file[1] === "files" ? dataDir : EXAMPLES_DIR;
            return {
                status: 200,
                body: { name, text: await readText(dir, name) },
            };
        }
        if (file?.[1] === "files" && method === "PUT") {
            const name = fileName(file[2]);
            const { text, dryRun } = await body();
            if (typeof text !== "string")
                throw new GameError("Tekst ontbreekt");
            const errors = checkFileText(
                name,
                text,
                pickLang(req.headers["accept-language"]),
            );
            if (errors.length || dryRun) {
                return {
                    status: errors.length ? 422 : 200,
                    body: { ok: !errors.length, errors },
                };
            }
            await backup(name);
            // Eerst naar een tijdelijk bestand, dan in één keer vervangen.
            const target = join(dataDir, name);
            await writeFile(
                `${target}.tmp`,
                text.endsWith("\n") ? text : `${text}\n`,
            );
            await rename(`${target}.tmp`, target);
            const content = await reloadContent();
            return {
                status: 200,
                body: {
                    ok: true,
                    errors: [],
                    content: summarizeContent(
                        content,
                        pickLang(req.headers["accept-language"]),
                    ),
                },
            };
        }

        if (path === "/api/admin/backups" && method === "GET") {
            return {
                status: 200,
                body: { backups: await listBackups(dataDir) },
            };
        }
        if (path === "/api/admin/backups" && method === "POST") {
            const made = await createBackup(dataDir, store);
            await pruneBackups(dataDir, backupKeep);
            return { status: 200, body: { ok: true, backup: made } };
        }
        if (path === "/api/admin/backups/restore" && method === "POST") {
            const { name, text, confirm } = await body(RESTORE_MAX_BYTES);
            if (confirm !== true)
                throw new GameError("Bevestiging ontbreekt", 400);
            if (!onRestore)
                throw new GameError("Terugzetten kan hier niet", 501);
            const source =
                typeof text === "string"
                    ? text
                    : await readBackup(dataDir, String(name ?? ""));
            const data = parseBackup(source);
            await verifyBackup(data, join(dataDir, "backups", "data"));
            // Eerst een back-up van de huidige staat, zodat dit terug te draaien is.
            const safety = await createBackup(dataDir, store);
            await pruneBackups(dataDir, Math.max(backupKeep, 2));
            // Antwoord eerst laten gaan; daarna sluit de server en start opnieuw.
            setTimeout(() => void onRestore(data), 500).unref();
            return {
                status: 200,
                body: { ok: true, restarting: true, safetyBackup: safety.name },
            };
        }
        const backupFile = path.match(/^\/api\/admin\/backups\/([^/]+)$/);
        if (backupFile && method === "GET") {
            const name = backupFile[1];
            return {
                status: 200,
                body: { name, text: await readBackup(dataDir, name) },
            };
        }

        if (gtfs && path.startsWith("/api/admin/gtfs")) {
            if (path === "/api/admin/gtfs" && method === "GET")
                return { status: 200, body: await gtfs.status() };
            const feed = path.match(
                /^\/api\/admin\/gtfs\/([^/]+)\/(import|analyze|reach|route)$/,
            );
            if (
                feed &&
                (feed[2] === "reach" || feed[2] === "route") &&
                method === "POST"
            ) {
                const input = await body(ANALYZE_MAX_BYTES);
                return {
                    status: 200,
                    body:
                        feed[2] === "reach"
                            ? await gtfs.reach(feed[1], input)
                            : await gtfs.route(feed[1], input),
                };
            }
            if (feed?.[2] === "import" && method === "POST") {
                return {
                    status: 202,
                    body: { ok: true, job: gtfs.startImport(feed[1]) },
                };
            }
            if (feed?.[2] === "analyze" && method === "POST") {
                return {
                    status: 200,
                    body: gtfs.analyze(feed[1], await body(ANALYZE_MAX_BYTES)),
                };
            }
            const one = path.match(/^\/api\/admin\/gtfs\/([^/]+)$/);
            if (one && method === "DELETE") {
                await gtfs.remove(one[1]);
                return { status: 200, body: { ok: true } };
            }
        }

        if (path === "/api/admin/feedback" && method === "GET") {
            return {
                status: 200,
                body: { feedback: store.listFeedback() },
            };
        }
        const feedbackOne = path.match(/^\/api\/admin\/feedback\/(\d+)$/);
        if (feedbackOne && method === "DELETE") {
            if (!store.deleteFeedback(Number(feedbackOne[1])))
                throw new GameError("Feedback niet gevonden", 404);
            return { status: 200, body: { ok: true } };
        }
        const game = path.match(/^\/api\/admin\/games\/([^/]+)$/);
        if (game && method === "DELETE") {
            const code = game[1].toUpperCase();
            if (!store.deleteGame(code))
                throw new GameError("Spel niet gevonden", 404);
            store.deleteGameResults(code);
            onGameDeleted(code);
            return { status: 200, body: { ok: true } };
        }
        const group = path.match(/^\/api\/admin\/groups\/([^/]+)$/);
        if (group && method === "DELETE") {
            if (!store.deleteGroup(group[1].toUpperCase()))
                throw new GameError("Speelgroep niet gevonden", 404);
            return { status: 200, body: { ok: true } };
        }
        if (path === "/api/admin/purge" && method === "POST") {
            const { days } = await body();
            const n = Number(days);
            if (!Number.isFinite(n) || n < 0)
                throw new GameError("Ongeldig aantal dagen");
            const before = new Set(store.listGames().map((g) => g.code));
            const removed = store.purgeIdle(Date.now(), n);
            const after = new Set(store.listGames().map((g) => g.code));
            for (const code of before)
                if (!after.has(code)) onGameDeleted(code);
            return { status: 200, body: { removed } };
        }
        throw new GameError("Niet gevonden", 404);
    };

    return { handle };
};
