/* global process */
// Regenerates public/airports.json from OurAirports (public domain).
// Only airports with scheduled (commercial) service and an IATA code are kept,
// so military bases with an IATA code (e.g. Gilze-Rijen, GLZ) are left out.
//
//   node scripts/update-airports.mjs [path/to/airports.csv]
import { readFile, writeFile } from "node:fs/promises";

import Papa from "papaparse";

const SOURCE =
    "https://raw.githubusercontent.com/davidmegginson/ourairports-data/main/airports.csv";

const csv = process.argv[2]
    ? await readFile(process.argv[2], "utf8")
    : await (await fetch(SOURCE)).text();

const { data } = Papa.parse(csv, { header: true, skipEmptyLines: true });

const round = (n) => Math.round(Number(n) * 1e5) / 1e5;

const airports = data
    .filter(
        (a) =>
            a.scheduled_service === "yes" &&
            a.iata_code &&
            ["large_airport", "medium_airport", "small_airport"].includes(
                a.type,
            ),
    )
    .map((a) => [
        round(a.longitude_deg),
        round(a.latitude_deg),
        a.iata_code,
        a.name,
    ])
    .sort((a, b) => a[2].localeCompare(b[2]));

await writeFile(
    new URL("../public/airports.json", import.meta.url),
    JSON.stringify(airports),
);
console.log(`Wrote ${airports.length} airports`);
