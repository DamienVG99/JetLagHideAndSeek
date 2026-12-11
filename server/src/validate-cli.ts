// Controleer kaart- en regelbestanden zonder de server te starten:
//   node src/validate-cli.ts /pad/naar/map
import { loadContent, summarizeContent } from "./content.ts";

const dir = process.argv[2] ?? process.env.DATA_DIR ?? "/data";
const content = await loadContent(dir);
if (!content.ok) {
    console.error(`Fouten in ${dir}:`);
    for (const error of content.errors) console.error(`  - ${error}`);
    process.exit(1);
}
console.log(JSON.stringify(summarizeContent(content), null, 2));
