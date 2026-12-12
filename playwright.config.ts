// End-to-end tests: echte spelserver (met verzonnen voorbeeldkaarten) en de app
// via `astro dev`. Starten met `pnpm exec playwright test`.
import { defineConfig } from "@playwright/test";

const APP_PORT = 4321;
const SERVER_PORT = 3000;

export default defineConfig({
    testDir: "e2e",
    // Eén spelserver en één database: tests draaien na elkaar.
    workers: 1,
    fullyParallel: false,
    timeout: 60_000,
    expect: { timeout: 15_000 },
    reporter: process.env.CI ? [["list"], ["github"]] : "list",
    use: {
        baseURL: `http://localhost:${APP_PORT}`,
        // Engelse brontekst in de app, zodat de tests niet van de taal afhangen.
        locale: "en-US",
        trace: "off",
        launchOptions: {
            // Lokaal (bijv. in de cloud) kan een al geïnstalleerde Chromium.
            executablePath: process.env.CHROMIUM_PATH || undefined,
        },
    },
    webServer: [
        {
            command: "node e2e/start-server.mjs",
            url: `http://localhost:${SERVER_PORT}/api/content`,
            env: { PORT: String(SERVER_PORT) },
            reuseExistingServer: !process.env.CI,
            timeout: 60_000,
        },
        {
            command: `pnpm exec astro dev --port ${APP_PORT}`,
            url: `http://localhost:${APP_PORT}/`,
            env: { BASE_PATH: "/" },
            reuseExistingServer: !process.env.CI,
            timeout: 120_000,
        },
    ],
});
