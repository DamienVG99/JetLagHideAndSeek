// Opslag in SQLite op het volume, zodat een herstart geen spel kwijtraakt.
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import type { Game } from "./game.ts";

/** Spellen zonder wijziging na zoveel dagen worden opgeruimd. */
const MAX_IDLE_DAYS = 14;

/**
 * Vult velden aan die oudere spellen (van voor latere versies) nog niet
 * hebben, zodat de rest van de server altijd een volledig spel krijgt.
 */
export const normalizeGame = (raw: any): Game => ({
    ...raw,
    size: raw.size ?? null,
    disabledExpansions: raw.disabledExpansions ?? [],
    content: raw.content ?? null,
    round: raw.round
        ? {
              ...raw.round,
              handLimitBonus: raw.round.handLimitBonus ?? 0,
              curses: raw.round.curses ?? [],
          }
        : null,
    results: (raw.results ?? []).map((r: any) => ({
        ...r,
        bonusMinutes: r.bonusMinutes ?? 0,
        finalHand: r.finalHand ?? [],
        scoreMs: r.scoreMs ?? r.seekingMs,
        asked: r.asked ?? [],
        questions: r.questions ?? [],
        hiderLocation: r.hiderLocation ?? null,
        log: r.log ?? [],
    })),
    options: { shareLocations: false, chat: true, ...raw.options },
    messages: raw.messages ?? [],
});

const hash = (token: string) =>
    createHash("sha256").update(token).digest("base64url");

export class Store {
    private db: DatabaseSync;

    constructor(dataDir: string) {
        mkdirSync(dataDir, { recursive: true });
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
            CREATE TABLE IF NOT EXISTS push_subscriptions (
                endpoint TEXT PRIMARY KEY,
                game_code TEXT NOT NULL,
                player_id TEXT NOT NULL,
                subscription TEXT NOT NULL
            );
        `);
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
                "INSERT INTO sessions (token_hash, game_code, player_id) VALUES (?, ?, ?)",
            )
            .run(hash(token), code, playerId);
        return token;
    }

    findSession(code: string, token: string) {
        const row = this.db
            .prepare(
                "SELECT player_id FROM sessions WHERE token_hash = ? AND game_code = ?",
            )
            .get(hash(token), code) as { player_id: string } | undefined;
        return row?.player_id ?? null;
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
    ) {
        this.db
            .prepare(
                `INSERT INTO push_subscriptions (endpoint, game_code, player_id, subscription)
                 VALUES (?, ?, ?, ?)
                 ON CONFLICT (endpoint) DO UPDATE SET game_code = excluded.game_code,
                   player_id = excluded.player_id, subscription = excluded.subscription`,
            )
            .run(
                subscription.endpoint,
                code,
                playerId,
                JSON.stringify(subscription),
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
                `SELECT subscription FROM push_subscriptions
                 WHERE game_code = ? AND player_id IN (${playerIds.map(() => "?").join(",")})`,
            )
            .all(code, ...playerIds) as { subscription: string }[];
        return rows.map((row) => JSON.parse(row.subscription));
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

    deleteGame(code: string) {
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
        const cutoff = now - days * 24 * 60 * 60 * 1000;
        const old = this.db
            .prepare("SELECT code FROM games WHERE updated_at < ?")
            .all(cutoff) as { code: string }[];
        for (const { code } of old) {
            this.deleteGame(code);
        }
        return old.length;
    }

    close() {
        this.db.close();
    }
}
