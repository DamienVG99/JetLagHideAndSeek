// Back-ups van het hele volume: één JSON-bestand per back-up in
// /data/backups/data/ met een consistente kopie van de database
// (`VACUUM INTO`) en de losse bestanden (kaarten, regels, sleutels).
import {
    mkdir,
    readdir,
    readFile,
    rename,
    rm,
    stat,
    writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { GameError } from "./errors.ts";
import type { Store } from "./store.ts";

export const DB_FILE = "games.sqlite";
/** Losse bestanden die in een back-up komen (als ze bestaan). */
export const PLAIN_FILES = ["cards.json", "rules.json", "vapid.json"] as const;
const PREFIX = "backup-";
const SUFFIX = ".json";
const FORMAT = 1;

export type BackupInfo = { name: string; size: number; createdAt: number };

export const backupDir = (dataDir: string) => join(dataDir, "backups", "data");

/** Alleen namen die wij zelf maken; voorkomt paden als `../x`. */
export const isBackupName = (name: string) =>
    /^backup-[0-9TZ-]+\.json$/.test(name);

export const createBackup = async (
    dataDir: string,
    store: Store,
    now = new Date(),
): Promise<BackupInfo> => {
    const dir = backupDir(dataDir);
    await mkdir(dir, { recursive: true });
    const stamp = now.toISOString().replace(/[:.]/g, "-");
    const tmpDb = join(dir, `${stamp}.sqlite.tmp`);
    const files: Record<string, string> = {};
    try {
        store.snapshotTo(tmpDb);
        files[DB_FILE] = (await readFile(tmpDb)).toString("base64");
    } finally {
        await rm(tmpDb, { force: true });
    }
    for (const name of PLAIN_FILES) {
        try {
            files[name] = (await readFile(join(dataDir, name))).toString(
                "base64",
            );
        } catch (e: any) {
            if (e?.code !== "ENOENT") throw e;
        }
    }
    const name = `${PREFIX}${stamp}${SUFFIX}`;
    const target = join(dir, name);
    const text = JSON.stringify({
        format: FORMAT,
        createdAt: now.toISOString(),
        files,
    });
    // Eerst tijdelijk, dan in één keer op zijn plek.
    await writeFile(`${target}.tmp`, text);
    await rename(`${target}.tmp`, target);
    return { name, size: text.length, createdAt: now.getTime() };
};

/** Nieuwste eerst. */
export const listBackups = async (dataDir: string): Promise<BackupInfo[]> => {
    const dir = backupDir(dataDir);
    let names: string[];
    try {
        names = await readdir(dir);
    } catch (e: any) {
        if (e?.code === "ENOENT") return [];
        throw e;
    }
    const list = await Promise.all(
        names.filter(isBackupName).map(async (name) => {
            const info = await stat(join(dir, name));
            return { name, size: info.size, createdAt: info.mtimeMs };
        }),
    );
    return list.sort((a, b) => b.name.localeCompare(a.name));
};

/** Bewaar de nieuwste `keep`; geeft de verwijderde namen terug. */
export const pruneBackups = async (dataDir: string, keep: number) => {
    const old = (await listBackups(dataDir)).slice(Math.max(0, keep));
    await Promise.all(
        old.map((b) => rm(join(backupDir(dataDir), b.name), { force: true })),
    );
    return old.map((b) => b.name);
};

export const readBackup = async (dataDir: string, name: string) => {
    if (!isBackupName(name)) throw new GameError("Onbekende back-up", 404);
    try {
        return await readFile(join(backupDir(dataDir), name), "utf8");
    } catch (e: any) {
        if (e?.code === "ENOENT") throw new GameError("Onbekende back-up", 404);
        throw e;
    }
};

export type BackupData = { format: number; files: Record<string, string> };

/** Leest en controleert de opbouw van een back-upbestand. */
export const parseBackup = (text: string): BackupData => {
    let data: any;
    try {
        data = JSON.parse(text);
    } catch {
        throw new GameError("Dit is geen geldig back-upbestand");
    }
    if (
        data?.format !== FORMAT ||
        typeof data.files !== "object" ||
        data.files === null ||
        typeof data.files[DB_FILE] !== "string"
    ) {
        throw new GameError("Dit is geen geldig back-upbestand");
    }
    return data;
};

/** Controleert of de database in de back-up heel is, vóór er iets verandert. */
export const verifyBackup = async (data: BackupData, workDir: string) => {
    await mkdir(workDir, { recursive: true });
    const tmp = join(workDir, `verify-${Date.now()}.sqlite.tmp`);
    try {
        await writeFile(tmp, Buffer.from(data.files[DB_FILE], "base64"));
        const db = new DatabaseSync(tmp, { readOnly: true });
        try {
            const check = db.prepare("PRAGMA integrity_check").get() as any;
            const games = db
                .prepare(
                    "SELECT name FROM sqlite_master WHERE type='table' AND name='games'",
                )
                .get();
            if (check?.integrity_check !== "ok" || !games)
                throw new Error("kapot");
        } finally {
            db.close();
        }
    } catch {
        throw new GameError("De database in deze back-up is beschadigd");
    } finally {
        await rm(tmp, { force: true });
    }
};

/** Schrijft de bestanden uit een back-up naar `targetDir` (server uit of gesloten). */
export const restoreFiles = async (data: BackupData, targetDir: string) => {
    await mkdir(targetDir, { recursive: true });
    const allowed = new Set<string>([DB_FILE, ...PLAIN_FILES]);
    const restored: string[] = [];
    for (const [name, b64] of Object.entries<string>(data.files)) {
        if (!allowed.has(name)) continue;
        // Eerst tijdelijk, dan in één keer op zijn plek.
        const target = join(targetDir, name);
        await writeFile(`${target}.tmp`, Buffer.from(b64, "base64"));
        await rename(`${target}.tmp`, target);
        restored.push(name);
    }
    // Oude WAL-bestanden horen bij de vorige database.
    await rm(join(targetDir, `${DB_FILE}-wal`), { force: true });
    await rm(join(targetDir, `${DB_FILE}-shm`), { force: true });
    return restored;
};

/** Zet een back-upbestand terug in `targetDir` (de server moet dan uit staan). */
export const restoreBackup = async (backupFile: string, targetDir: string) =>
    restoreFiles(parseBackup(await readFile(backupFile, "utf8")), targetDir);

/**
 * Dagelijkse back-up op `hour` (lokale tijd van de server). Controleert elke
 * minuut en maakt er één per dag, ook als de server pas later opstart.
 */
export const scheduleBackups = (options: {
    dataDir: string;
    store: Store;
    keep: number;
    hour: number;
}) => {
    let running = false;
    const tick = async () => {
        if (running) return;
        const now = new Date();
        if (now.getHours() < options.hour) return;
        running = true;
        try {
            const [latest] = await listBackups(options.dataDir);
            const today = new Date(now).setHours(0, 0, 0, 0);
            if (!latest || latest.createdAt < today + options.hour * 3600_000) {
                await createBackup(options.dataDir, options.store, now);
                await pruneBackups(options.dataDir, options.keep);
            }
        } catch (e) {
            console.error("Back-up mislukt:", e);
        } finally {
            running = false;
        }
    };
    void tick();
    const timer = setInterval(tick, 60_000);
    timer.unref();
    return () => clearInterval(timer);
};
