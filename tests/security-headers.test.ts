import { readFileSync } from "node:fs";

import { expect, test } from "vitest";

// Bewijs-video's worden als blob-adres afgespeeld; zonder media-src valt de
// CSP terug op default-src 'self' en blokkeert de browser ze.
test("CSP staat video van blob-adressen toe", () => {
    const conf = readFileSync("docker/security-headers.conf", "utf8");
    expect(conf).toMatch(/media-src [^;"]*blob:/);
});
