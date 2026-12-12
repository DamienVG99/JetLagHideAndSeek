// Terugzetten: node src/restore-cli.ts <back-upbestand> [datamap]
// Stop de server eerst; bestaande bestanden worden overschreven.
import { restoreBackup } from "./backup.ts";

const [file, dir = process.env.DATA_DIR ?? "/data"] = process.argv.slice(2);
if (!file) {
    console.error(
        "Gebruik: node src/restore-cli.ts <back-upbestand> [datamap]",
    );
    process.exit(1);
}
const restored = await restoreBackup(file, dir);
console.log(`Teruggezet in ${dir}: ${restored.join(", ")}`);
