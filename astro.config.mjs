// @ts-check
import { copyFileSync, mkdirSync } from "node:fs";

import react from "@astrojs/react";
import tailwind from "@astrojs/tailwind";
import AstroPWA from "@vite-pwa/astro";
import { defineConfig } from "astro/config";

/**
 * De rekenmodule van arcgis (afstanden en buffers) zelf meeleveren in
 * plaats van hem bij js.arcgis.com op te halen.
 */
const copyArcgisAssets = () => ({
    name: "copy-arcgis-assets",
    buildStart() {
        const file = "esri/geometry/support/pe-wasm.wasm";
        mkdirSync("public/arcgis/esri/geometry/support", { recursive: true });
        copyFileSync(
            `node_modules/@arcgis/core/assets/${file}`,
            `public/arcgis/${file}`,
        );
    },
});

// https://astro.build/config
export default defineConfig({
    integrations: [
        react(),
        tailwind({
            applyBaseStyles: false,
        }),
        AstroPWA({
            // Nieuwe versie: meteen gebruiken (geen "update beschikbaar"-knop).
            registerType: "autoUpdate",
            workbox: {
                // Rekenmodule van arcgis (2,8 MB) niet in de precache, wel
                // bij eerste gebruik bewaard (zie runtimeCaching).
                globIgnores: ["**/arcgis/**"],
                // Meldingen van de spelserver (public/push-sw.js)
                importScripts: ["push-sw.js"],
                // De spelserver en Overpass nooit vanuit de cache beantwoorden.
                navigateFallbackDenylist: [/^\/api\//, /^\/overpass\//],
                runtimeCaching: [
                    {
                        // Kaarttegels die je bekeken hebt blijven bewaard,
                        // zodat de kaart bij slecht bereik blijft werken.
                        urlPattern: ({ url }) =>
                            /(^|\.)(basemaps\.cartocdn\.com|tile\.openstreetmap\.org|tile\.thunderforest\.com)$/.test(
                                url.hostname,
                            ),
                        handler: "CacheFirst",
                        options: {
                            cacheName: "map-tiles",
                            expiration: {
                                maxEntries: 5000,
                                maxAgeSeconds: 30 * 24 * 60 * 60,
                            },
                            cacheableResponse: { statuses: [0, 200] },
                        },
                    },
                    {
                        // Gegevens van de app zelf (vliegvelden, kustlijn,
                        // rekenmodule): eerst de cache, op de achtergrond verversen.
                        urlPattern: ({ url, sameOrigin }) =>
                            sameOrigin &&
                            /\.(json|geojson|wasm)$/.test(url.pathname),
                        handler: "StaleWhileRevalidate",
                        options: { cacheName: "app-data" },
                    },
                ],
            },
            manifest: {
                name: "Jet Lag Hide and Seek Map Generator",
                short_name: "Map Generator",
                description:
                    "Automatically generate maps for Jet Lag The Game: Hide and Seek with ease! Simply name the questions and watch the map eliminate hundreds of possibilities in seconds.",
                icons: [
                    {
                        src: "JLIcon.png",
                        sizes: "1080x1080",
                        type: "image/png",
                    },
                    {
                        src: "android-chrome-192x192.png",
                        sizes: "192x192",
                        type: "image/png",
                    },
                    {
                        src: "android-chrome-512x512.png",
                        sizes: "512x512",
                        type: "image/png",
                    },
                ],
                display: "standalone",
                theme_color: "#1F2F3F",
            },
        }),
    ],
    vite: {
        plugins: [copyArcgisAssets()],
        server: {
            // Lokaal ontwikkelen: spelserver (server/, npm run dev) op :3000
            proxy: {
                "/api": { target: "http://localhost:3000", ws: true },
            },
        },
    },
    devToolbar: {
        enabled: false,
    },
    // Overschrijfbaar bij het bouwen, bijv. voor het Docker-image (BASE_PATH=/).
    site: process.env.SITE_URL || "https://taibeled.github.io",
    base: process.env.BASE_PATH || "JetLagHideAndSeek",
});
