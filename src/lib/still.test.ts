import { describe, expect, it } from "vitest";

import { hasMoved, stillRadius } from "./still";

describe("stilstaan herkennen", () => {
    it("neemt GPS-ruis niet voor lopen", () => {
        expect(hasMoved(40, 60, 50)).toBe(false);
    });
    it("ziet echt lopen wel", () => {
        expect(hasMoved(150, 20, 20)).toBe(true);
    });
    it("houdt een minimum en maximum aan", () => {
        expect(stillRadius(null)).toBe(25);
        expect(stillRadius(500)).toBe(100);
    });
});
