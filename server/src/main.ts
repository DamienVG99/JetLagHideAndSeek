import { type BackupData, restoreFiles } from "./backup.ts";
import { parseFeeds } from "./gtfs.ts";
import { createServer } from "./server.ts";

const port = Number(process.env.PORT ?? 3000);
const dataDir = process.env.DATA_DIR ?? "/data";

const adminPassword = process.env.ADMIN_PASSWORD || undefined;
if (!adminPassword)
    console.log("Beheer staat uit (zet ADMIN_PASSWORD om het aan te zetten)");
// Dagelijkse back-up (servertijd); BACKUP_KEEP=0 zet ze uit.
const backupKeep = Number(process.env.BACKUP_KEEP ?? 7);
const backupHour = Number(process.env.BACKUP_HOUR ?? 4);
let server: Awaited<ReturnType<typeof createServer>>;
// Terugzetten vanaf de beheerpagina: server sluiten, bestanden vervangen en
// stoppen; Docker (restart: unless-stopped) start hem met de nieuwe gegevens.
const onRestore = async (data: BackupData) => {
    await server.close();
    await restoreFiles(data, dataDir);
    console.log("Back-up teruggezet; de server start opnieuw");
    process.exit(0);
};
server = await createServer({
    dataDir,
    adminPassword,
    pushSubject: process.env.PUSH_SUBJECT,
    onRestore,
    trustedProxies: Number(process.env.TRUSTED_PROXIES ?? 1),
    backupKeep: Number.isFinite(backupKeep) ? backupKeep : 7,
    backupHour: Number.isFinite(backupHour) ? backupHour : 4,
    overpassUrl: process.env.OVERPASS_URL || undefined,
    // Leeg laten = Nederland; GTFS_FEEDS=- zet de zoneplanner uit.
    gtfsMemoryMb: Number(process.env.GTFS_MEMORY_MB) || undefined,
    gtfsRoutingDays: (
        process.env.GTFS_ROUTING_DAYS ?? "weekday saturday sunday"
    )
        .split(/[\s,]+/)
        .filter((d) => ["weekday", "saturday", "sunday"].includes(d)) as any,
    gtfsFeeds:
        process.env.GTFS_FEEDS === "-"
            ? []
            : parseFeeds(process.env.GTFS_FEEDS || undefined),
    // Live voertuigposities (GTFS-realtime); VEHICLE_POSITIONS_URL=- zet ze uit.
    vehiclePositionsUrl:
        process.env.VEHICLE_POSITIONS_URL === "-"
            ? undefined
            : process.env.VEHICLE_POSITIONS_URL ||
              "https://gtfs.ovapi.nl/nl/vehiclePositions.pb",
    alertWebhookUrl: process.env.ALERT_WEBHOOK_URL || undefined,
});
server.http.listen(port, () => {
    console.log(`Spelserver luistert op :${port} (data: ${dataDir})`);
});

const stop = async () => {
    await server.close();
    process.exit(0);
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
