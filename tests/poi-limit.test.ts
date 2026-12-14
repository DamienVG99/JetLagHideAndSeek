import * as turf from "@turf/turf";
import { describe, expect, it } from "vitest";

import { nearestPois } from "@/maps/questions/poi-limit";

describe("nearestPois", () => {
    const grid = Array.from({ length: 1500 }, (_, i) =>
        turf.point([5 + (i % 50) * 0.01, 52 + Math.floor(i / 50) * 0.01]),
    );

    it("laat een kleine lijst ongemoeid", () => {
        expect(nearestPois(grid.slice(0, 10), 52, 5, 400)).toHaveLength(10);
    });

    it("houdt de dichtstbijzijnde punten over", () => {
        const out = nearestPois(grid, 52, 5, 100);
        expect(out).toHaveLength(100);
        expect(out).toContain(grid[0]);
        expect(out).not.toContain(grid[1499]);
    });
});
