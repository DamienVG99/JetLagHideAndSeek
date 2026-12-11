// Opslag in SQLite op het volume, zodat een herstart geen spel kwijtraakt.
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import type { Game } from "./game.ts";

/** Spellen zonder wijziging na zoveel dagen worden opgeruimd. */
const MAX_IDLE_DAYS = 14;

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
        `);
    }

    getGame(code: string): Game | null {
        const row = this.db
            .prepare("SELECT state FROM games WHERE code = ?")
            .get(code) as { state: string } | undefined;
        return row ? (JSON.parse(row.state) as Game) : null;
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

    /** Alle spellen, nieuwste eerst (voor de beheerpagina). */
    listGames(): Game[] {
        const rows = this.db
            .prepare("SELECT state FROM games ORDER BY updated_at DESC")
            .all() as { state: string }[];
        return rows.map((row) => JSON.parse(row.state) as Game);
    }

    deleteGame(code: string) {
        this.db.prepare("DELETE FROM sessions WHERE game_code = ?").run(code);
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
            this.db
                .prepare("DELETE FROM sessions WHERE game_code = ?")
                .run(code);
            this.db.prepare("DELETE FROM games WHERE code = ?").run(code);
        }
        return old.length;
    }

    close() {
        this.db.close();
    }
}
