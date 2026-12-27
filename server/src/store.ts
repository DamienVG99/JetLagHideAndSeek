// Opslag in SQLite op het volume, zodat een herstart geen spel kwijtraakt.
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { DEFAULT_OPTIONS, type Game } from "./game.ts";
import { DEFAULT_LATE_ANSWER } from "./content.ts";
import type { Group, GroupResult } from "./groups.ts";

/** Spellen zonder wijziging na zoveel dagen worden opgeruimd. */
const MAX_IDLE_DAYS = 14;
/** Foto's van foto-vragen blijven hooguit zoveel dagen bewaard. */
export const PHOTO_MAX_DAYS = 7;

/**
 * Vult velden aan die oudere spellen (van voor latere versies) nog niet
 * hebben, zodat de rest van de server altijd een volledig spel krijgt.
 */
export const normalizeGame = (raw: any): Game => ({
    ...raw,
    size: raw.size ?? null,
    groupCode: raw.groupCode ?? null,
    disabledExpansions: raw.disabledExpansions ?? [],
    content: raw.content
        ? {
              ...raw.content,
              rules: {
                  ...raw.content.rules,
                  lateAnswer: {
                      ...DEFAULT_LATE_ANSWER,
                      ...raw.content.rules?.lateAnswer,
                  },
              },
          }
        : null,
    round: raw.round
        ? {
              ...raw.round,
              handLimitBonus: raw.round.handLimitBonus ?? 0,
              penaltyMinutes: raw.round.penaltyMinutes ?? 0,
              freeQuestions: raw.round.freeQuestions ?? 0,
              extraDraw: raw.round.extraDraw ?? null,
              excludedSubjects: raw.round.excludedSubjects ?? [],
              curses: (raw.round.curses ?? []).map((c: any) => ({
                  ...c,
                  cost: c.cost ?? null,
                  completionProof: c.completionProof ?? "none",
              })),
              moves: raw.round.moves ?? [],
              timeTraps: raw.round.timeTraps ?? [],
              endgameAt: raw.round.endgameAt ?? null,
              banUntil: raw.round.banUntil ?? null,
              endgameOutsideAt: raw.round.endgameOutsideAt ?? null,
              hiderStop: raw.round.hiderStop ?? null,
              hiderStart: raw.round.hiderStart ?? null,
          }
        : null,
    results: (raw.results ?? []).map((r: any) => ({
        ...r,
        bonusMinutes: r.bonusMinutes ?? 0,
        pausedMs: r.pausedMs ?? 0,
        finalHand: r.finalHand ?? [],
        scoreMs: r.scoreMs ?? r.seekingMs,
        asked: r.asked ?? [],
        questions: r.questions ?? [],
        hiderLocation: r.hiderLocation ?? null,
        log: r.log ?? [],
    })),
    options: { ...DEFAULT_OPTIONS, ...raw.options },
    messages: raw.messages ?? [],
});

/** Losse feedback (zonder ronde) per speler per spel. */
const MAX_LOOSE_FEEDBACK = 20;

export type Feedback = {
    id: number;
    gameCode: string;
    /** Ronde waar de feedback bij hoort; null = losse feedback. */
    round: number | null;
    playerId: string;
    playerName: string;
    teamName: string | null;
    role: "hider" | "seeker" | "none";
    /** 1 (slecht) tot 5 (top); losse feedback hoeft geen cijfer. */
    rating: number | null;
    text: string;
    createdAt: number;
};

/** Sessies die zoveel dagen niet gebruikt zijn, verlopen. */
export const SESSION_MAX_IDLE_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

const hash = (token: string) =>
    createHash("sha256").update(token).digest("base64url");

export class Store {
    private db: DatabaseSync;
    /** Foto's van foto-vragen: `<dataDir>/photos/<spelcode>/<id>`. */
    readonly photosDir: string;

    constructor(dataDir: string) {
        mkdirSync(dataDir, { recursive: true });
        this.photosDir = join(dataDir, "photos");
        this.db = new DatabaseSync(join(dataDir, "games.sqlite"));
        this.db.exec(`
            PRAGMA journal_mode = WAL;
            CREATE TABLE IF NOT EXISTS games (
                code TEXT PRIMARY KEY,
                state TEXT NOT NULL,
                updated_at INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS sessions (
                token_hash TEXT PRIMARY KEY,
                game_code TEXT NOT NULL,
                player_id TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS sessions_game ON sessions (game_code);
            CREATE TABLE IF NOT EXISTS groups (
                code TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                created_at INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS group_results (
                group_code TEXT NOT NULL,
                game_code TEXT NOT NULL,
                started_at INTEGER NOT NULL,
                result TEXT NOT NULL,
                PRIMARY KEY (game_code, started_at)
            );
            CREATE INDEX IF NOT EXISTS group_results_group ON group_results (group_code);
            CREATE TABLE IF NOT EXISTS feedback (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                game_code TEXT NOT NULL,
                round INTEGER,
                player_id TEXT NOT NULL,
                player_name TEXT NOT NULL,
                team_name TEXT,
                role TEXT NOT NULL,
                rating INTEGER,
                text TEXT NOT NULL,
                created_at INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS push_subscriptions (
                endpoint TEXT PRIMARY KEY,
                game_code TEXT NOT NULL,
                player_id TEXT NOT NULL,
                subscription TEXT NOT NULL
            );
        `);
        this.ensureLangColumn();
        this.ensureLastUsedColumn();
    }

    /** Laatste gebruik van een sessie (kolom van een latere versie). */
    private ensureLastUsedColumn() {
        const columns = this.db
            .prepare("PRAGMA table_info(sessions)")
            .all() as { name: string }[];
        if (!columns.some((c) => c.name === "last_used")) {
            this.db.exec(
                "ALTER TABLE sessions ADD COLUMN last_used INTEGER NOT NULL DEFAULT 0",
            );
            // Bestaande sessies beginnen met een volle periode.
            this.db
                .prepare("UPDATE sessions SET last_used = ?")
                .run(Date.now());
        }
    }

    /** Taal van meldingen per aanmelding (kolom van een latere versie). */
    private ensureLangColumn() {
        const columns = this.db
            .prepare("PRAGMA table_info(push_subscriptions)")
            .all() as { name: string }[];
        if (!columns.some((c) => c.name === "lang")) {
            this.db.exec(
                "ALTER TABLE push_subscriptions ADD COLUMN lang TEXT NOT NULL DEFAULT 'en'",
            );
        }
    }

    getGame(code: string): Game | null {
        const row = this.db
            .prepare("SELECT state FROM games WHERE code = ?")
            .get(code) as { state: string } | undefined;
        return row ? normalizeGame(JSON.parse(row.state)) : null;
    }

    hasGame(code: string) {
        return !!this.db
            .prepare("SELECT 1 FROM games WHERE code = ?")
            .get(code);
    }

    saveGame(game: Game) {
        this.db
            .prepare(
                `INSERT INTO games (code, state, updated_at) VALUES (?, ?, ?)
                 ON CONFLICT (code) DO UPDATE SET state = excluded.state, updated_at = excluded.updated_at`,
            )
            .run(game.code, JSON.stringify(game), game.updatedAt);
    }

    /** Maakt een sessie aan en geeft het (geheime) token terug. */
    createSession(code: string, playerId: string) {
        const token = randomBytes(24).toString("base64url");
        this.db
            .prepare(
                "INSERT INTO sessions (token_hash, game_code, player_id, last_used) VALUES (?, ?, ?, ?)",
            )
            .run(hash(token), code, playerId, Date.now());
        return token;
    }

    findSession(code: string, token: string, now = Date.now()) {
        const row = this.db
            .prepare(
                "SELECT player_id, last_used FROM sessions WHERE token_hash = ? AND game_code = ?",
            )
            .get(hash(token), code) as
            | { player_id: string; last_used: number }
            | undefined;
        if (!row) return null;
        if (now - row.last_used > SESSION_MAX_IDLE_DAYS * DAY_MS) {
            // Verlopen: meteen weg, ook als de opruiming nog niet draaide.
            this.db
                .prepare("DELETE FROM sessions WHERE token_hash = ?")
                .run(hash(token));
            return null;
        }
        // Hooguit eens per uur bijwerken: niet bij elk verzoek schrijven.
        if (now - row.last_used > 60 * 60 * 1000) {
            this.db
                .prepare(
                    "UPDATE sessions SET last_used = ? WHERE token_hash = ?",
                )
                .run(now, hash(token));
        }
        return row.player_id;
    }

    /** Verwijdert sessies die zoveel dagen niet gebruikt zijn. */
    purgeSessions(now = Date.now(), days = SESSION_MAX_IDLE_DAYS) {
        const result = this.db
            .prepare("DELETE FROM sessions WHERE last_used < ?")
            .run(now - days * DAY_MS);
        return Number(result.changes);
    }

    deleteSessions(code: string, playerId: string) {
        this.db
            .prepare(
                "DELETE FROM sessions WHERE game_code = ? AND player_id = ?",
            )
            .run(code, playerId);
    }

    savePushSubscription(
        code: string,
        playerId: string,
        subscription: { endpoint: string },
        lang: "en" | "nl" = "en",
    ) {
        this.db
            .prepare(
                `INSERT INTO push_subscriptions (endpoint, game_code, player_id, subscription, lang)
                 VALUES (?, ?, ?, ?, ?)
                 ON CONFLICT (endpoint) DO UPDATE SET game_code = excluded.game_code,
                   player_id = excluded.player_id, subscription = excluded.subscription,
                   lang = excluded.lang`,
            )
            .run(
                subscription.endpoint,
                code,
                playerId,
                JSON.stringify(subscription),
                lang,
            );
    }

    deletePushSubscription(endpoint: string) {
        this.db
            .prepare("DELETE FROM push_subscriptions WHERE endpoint = ?")
            .run(endpoint);
    }

    pushSubscriptions(code: string, playerIds: string[]) {
        if (!playerIds.length) return [];
        const rows = this.db
            .prepare(
                `SELECT subscription, lang FROM push_subscriptions
                 WHERE game_code = ? AND player_id IN (${playerIds.map(() => "?").join(",")})`,
            )
            .all(code, ...playerIds) as {
            subscription: string;
            lang: string;
        }[];
        return rows.map((row) => ({
            ...JSON.parse(row.subscription),
            lang: row.lang === "nl" ? "nl" : "en",
        }));
    }

    // ---------- Speelgroepen ----------

    createGroup(group: Group) {
        this.db
            .prepare(
                "INSERT INTO groups (code, name, created_at) VALUES (?, ?, ?)",
            )
            .run(group.code, group.name, group.createdAt);
    }

    getGroup(code: string): Group | null {
        const row = this.db
            .prepare(
                "SELECT code, name, created_at AS createdAt FROM groups WHERE code = ?",
            )
            .get(code) as Group | undefined;
        return row ? { ...row } : null;
    }

    listGroups(): (Group & { games: number; rounds: number })[] {
        const rows = this.db
            .prepare(
                `SELECT g.code, g.name, g.created_at AS createdAt,
                    COUNT(DISTINCT r.game_code) AS games, COUNT(r.game_code) AS rounds
                 FROM groups g LEFT JOIN group_results r ON r.group_code = g.code
                 GROUP BY g.code ORDER BY g.created_at DESC`,
            )
            .all() as any[];
        return rows.map((row) => ({
            code: row.code,
            name: row.name,
            createdAt: Number(row.createdAt),
            games: Number(row.games),
            rounds: Number(row.rounds),
        }));
    }

    /** Verwijdert de groep en zijn stand; spellen worden losgekoppeld. */
    deleteGroup(code: string) {
        for (const game of this.listGames()) {
            if (game.groupCode === code) {
                this.saveGame({ ...game, groupCode: null });
            }
        }
        this.db
            .prepare("DELETE FROM group_results WHERE group_code = ?")
            .run(code);
        return (
            Number(
                this.db.prepare("DELETE FROM groups WHERE code = ?").run(code)
                    .changes,
            ) > 0
        );
    }

    /** Bewaart de rondes van een spel bij zijn groep (of haalt ze weg bij null). */
    syncGroupResults(game: Game, results: GroupResult[]) {
        if (!game.groupCode) {
            this.db
                .prepare("DELETE FROM group_results WHERE game_code = ?")
                .run(game.code);
            return;
        }
        const upsert = this.db.prepare(
            `INSERT INTO group_results (group_code, game_code, started_at, result)
             VALUES (?, ?, ?, ?)
             ON CONFLICT (game_code, started_at) DO UPDATE SET
               group_code = excluded.group_code, result = excluded.result`,
        );
        for (const result of results) {
            upsert.run(
                game.groupCode,
                game.code,
                result.startedAt,
                JSON.stringify(result),
            );
        }
    }

    groupResults(code: string): GroupResult[] {
        const rows = this.db
            .prepare("SELECT result FROM group_results WHERE group_code = ?")
            .all(code) as { result: string }[];
        return rows.map((row) => JSON.parse(row.result));
    }

    deleteGameResults(gameCode: string) {
        this.db
            .prepare("DELETE FROM group_results WHERE game_code = ?")
            .run(gameCode);
    }

    /**
     * Feedback na een ronde; een speler kan die per ronde aanpassen. Blijft
     * bewaard als het spel wordt opgeruimd, zodat de beheerder het later leest.
     */
    saveFeedback(f: Omit<Feedback, "id">) {
        // Per ronde één keer per speler (opnieuw sturen past aan); losse
        // feedback zonder ronde mag vaker, maar niet eindeloos.
        if (f.round !== null) {
            this.db
                .prepare(
                    "DELETE FROM feedback WHERE game_code = ? AND round = ? AND player_id = ?",
                )
                .run(f.gameCode, f.round, f.playerId);
        } else {
            const { n } = this.db
                .prepare(
                    "SELECT COUNT(*) AS n FROM feedback WHERE game_code = ? AND round IS NULL AND player_id = ?",
                )
                .get(f.gameCode, f.playerId) as { n: number };
            if (n >= MAX_LOOSE_FEEDBACK) return false;
        }
        this.db
            .prepare(
                `INSERT INTO feedback (game_code, round, player_id, player_name, team_name, role, rating, text, created_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            )
            .run(
                f.gameCode,
                f.round,
                f.playerId,
                f.playerName,
                f.teamName,
                f.role,
                f.rating,
                f.text,
                f.createdAt,
            );
        return true;
    }

    /** Alle feedback, nieuwste eerst. */
    listFeedback(): Feedback[] {
        return (
            this.db
                .prepare("SELECT * FROM feedback ORDER BY created_at DESC")
                .all() as any[]
        ).map((r) => ({
            id: r.id,
            gameCode: r.game_code,
            round: r.round,
            playerId: r.player_id,
            playerName: r.player_name,
            teamName: r.team_name,
            role: r.role,
            rating: r.rating,
            text: r.text,
            createdAt: r.created_at,
        }));
    }

    deleteFeedback(id: number) {
        return (
            Number(
                this.db.prepare("DELETE FROM feedback WHERE id = ?").run(id)
                    .changes,
            ) > 0
        );
    }

    /** Spellen die nu lopen (voor de klokken). */
    playingGames(): Game[] {
        return this.listGames().filter((game) => game.status === "playing");
    }

    /** Alle spellen, nieuwste eerst (voor de beheerpagina). */
    listGames(): Game[] {
        const rows = this.db
            .prepare("SELECT state FROM games ORDER BY updated_at DESC")
            .all() as { state: string }[];
        return rows.map((row) => normalizeGame(JSON.parse(row.state)));
    }

    /** Verwijdert alle foto's van een spel (na het spel of bij verwijderen). */
    deletePhotos(code: string) {
        rmSync(join(this.photosDir, code), { recursive: true, force: true });
    }

    /**
     * Ruimt foto's op die ouder zijn dan `PHOTO_MAX_DAYS`, en van spellen die
     * niet meer bestaan. Lege mappen verdwijnen mee.
     */
    purgePhotos(now = Date.now()) {
        const cutoff = now - PHOTO_MAX_DAYS * 24 * 60 * 60 * 1000;
        if (!existsSync(this.photosDir)) return;
        for (const code of readdirSync(this.photosDir)) {
            const dir = join(this.photosDir, code);
            if (!this.hasGame(code)) {
                rmSync(dir, { recursive: true, force: true });
                continue;
            }
            for (const file of readdirSync(dir)) {
                if (statSync(join(dir, file)).mtimeMs < cutoff) {
                    rmSync(join(dir, file), { force: true });
                }
            }
            if (!readdirSync(dir).length) rmSync(dir, { recursive: true });
        }
    }

    deleteGame(code: string) {
        this.deletePhotos(code);
        this.db.prepare("DELETE FROM sessions WHERE game_code = ?").run(code);
        this.db
            .prepare("DELETE FROM push_subscriptions WHERE game_code = ?")
            .run(code);
        return (
            Number(
                this.db.prepare("DELETE FROM games WHERE code = ?").run(code)
                    .changes,
            ) > 0
        );
    }

    /** Ruimt spellen op die zoveel dagen niet veranderd zijn. */
    purgeIdle(now = Date.now(), days = MAX_IDLE_DAYS) {
        this.purgePhotos(now);
        const cutoff = now - days * 24 * 60 * 60 * 1000;
        const old = this.db
            .prepare("SELECT code FROM games WHERE updated_at < ?")
            .all(cutoff) as { code: string }[];
        for (const { code } of old) {
            this.deleteGame(code);
        }
        return old.length;
    }

    /** Consistente kopie van de database naar `file` (bestaat nog niet). */
    snapshotTo(file: string) {
        this.db.prepare("VACUUM INTO ?").run(file);
    }

    close() {
        this.db.close();
    }
}
