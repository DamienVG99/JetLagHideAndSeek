// Back-ups van het hele volume: één JSON-bestand per back-up in
// /data/backups/data/ met een consistente kopie van de database
// (`VACUUM INTO`) en de losse bestanden (kaarten, regels, sleutels).
import {
    mkdir,
    readdir,
    readFile,
    rm,
    stat,
    writeFile,
} from "node:fs/promises";
import { join } from "node:path";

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
    const { rename } = await import("node:fs/promises");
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

/** Zet een back-up terug in `targetDir` (de server moet dan uit staan). */
export const restoreBackup = async (backupFile: string, targetDir: string) => {
    const data = JSON.parse(await readFile(backupFile, "utf8"));
    if (data?.format !== FORMAT || typeof data.files !== "object")
        throw new Error("Geen geldig back-upbestand");
    await mkdir(targetDir, { recursive: true });
    const allowed = new Set<string>([DB_FILE, ...PLAIN_FILES]);
    const restored: string[] = [];
    for (const [name, b64] of Object.entries<string>(data.files)) {
        if (!allowed.has(name)) continue;
        await writeFile(join(targetDir, name), Buffer.from(b64, "base64"));
        restored.push(name);
    }
    // Oude WAL-bestanden horen bij de vorige database.
    await rm(join(targetDir, `${DB_FILE}-wal`), { force: true });
    await rm(join(targetDir, `${DB_FILE}-shm`), { force: true });
    return restored;
};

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
