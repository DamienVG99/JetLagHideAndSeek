import { defineConfig } from "vitest/config";

export default defineConfig({
    test: {
        // server/ heeft eigen tests (node --test)
        include: ["tests/**/*.test.ts"],
        setupFiles: ["tests/setup.ts"],
        alias: {
            "@/": new URL("./src/", import.meta.url).pathname,
        },
    },
});
