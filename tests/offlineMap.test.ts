import { describe, expect, it } from "vitest";

import { BlobSource, formatMegabytes } from "@/lib/offlineMap";

describe("offlineMap", () => {
    it("leest een bytebereik uit het bewaarde bestand", async () => {
        const source = new BlobSource(new Blob(["0123456789"]), "sleutel");
        const { data } = await source.getBytes(3, 4);
        expect(new TextDecoder().decode(data)).toBe("3456");
        expect(source.getKey()).toBe("sleutel");
    });

    it("toont de grootte in MB, minimaal 1", () => {
        expect(formatMegabytes(200)).toBe("1 MB");
        expect(formatMegabytes(42_600_000)).toBe("43 MB");
    });
});
