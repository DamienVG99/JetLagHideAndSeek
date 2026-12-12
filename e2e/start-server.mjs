// Start de spelserver voor de e2e-tests met een lege, tijdelijke datamap en de
// verzonnen voorbeeldkaarten uit server/examples (nooit officiële kaarten).
import { spawn } from "node:child_process";
import { cpSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dataDir = mkdtempSync(join(tmpdir(), "jlhs-e2e-"));
cpSync("server/examples", dataDir, { recursive: true });

const child = spawn("node", ["src/main.ts"], {
    cwd: "server",
    stdio: "inherit",
    env: {
        ...process.env,
        DATA_DIR: dataDir,
        BACKUP_KEEP: "0",
        // Genoeg ruimte voor snelle tests vanaf één adres.
        TRUSTED_PROXIES: "0",
    },
});
child.on("exit", (code) => process.exit(code ?? 0));
for (const signal of ["SIGTERM", "SIGINT"]) {
    process.on(signal, () => child.kill(signal));
}
