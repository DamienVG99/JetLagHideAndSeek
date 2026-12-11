// arcgis laadt zijn rekenmodule (pe-wasm) in Node met require en een pad op
// schijf; vitest draait als ES-module zonder require.
import { createRequire } from "node:module";

import esriConfig from "@arcgis/core/config.js";

(globalThis as any).require ??= createRequire(import.meta.url);
(globalThis as any).__dirname ??= new URL(".", import.meta.url).pathname;
esriConfig.assetsPath = new URL(
    "../node_modules/@arcgis/core/assets",
    import.meta.url,
).pathname;
