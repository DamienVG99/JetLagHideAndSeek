import { afterEach, describe, expect, it, vi } from "vitest";

import { cacheFetchFirst } from "@/maps/api/cache";

const delayedResponse = (
    ms: number,
    status: number,
    body: string,
    signal?: AbortSignal | null,
) =>
    new Promise<Response>((resolve, reject) => {
        const t = setTimeout(() => resolve(new Response(body, { status })), ms);
        signal?.addEventListener("abort", () => {
            clearTimeout(t);
            reject(new DOMException("Aborted", "AbortError"));
        });
    });

describe("cacheFetchFirst", () => {
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it("uses the next mirror when the first is slow", async () => {
        const fetchMock = vi.fn((url: string, init?: RequestInit) =>
            url === "a"
                ? delayedResponse(1000, 200, "slow", init?.signal)
                : delayedResponse(10, 200, "fast", init?.signal),
        );
        vi.stubGlobal("fetch", fetchMock);

        const start = Date.now();
        const res = await cacheFetchFirst(["a", "b"], undefined, undefined, 50);
        expect(await res.text()).toBe("fast");
        expect(Date.now() - start).toBeLessThan(500);
        expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it("falls back immediately when the first mirror errors", async () => {
        const fetchMock = vi.fn((url: string, init?: RequestInit) =>
            url === "a"
                ? delayedResponse(5, 504, "", init?.signal)
                : delayedResponse(5, 200, "ok", init?.signal),
        );
        vi.stubGlobal("fetch", fetchMock);

        const start = Date.now();
        const res = await cacheFetchFirst(
            ["a", "b"],
            undefined,
            undefined,
            10_000,
        );
        expect(await res.text()).toBe("ok");
        expect(Date.now() - start).toBeLessThan(500);
    });

    it("does not contact other mirrors when the first is fast", async () => {
        const fetchMock = vi.fn((_url: string, init?: RequestInit) =>
            delayedResponse(5, 200, "ok", init?.signal),
        );
        vi.stubGlobal("fetch", fetchMock);

        await cacheFetchFirst(["a", "b", "c"], undefined, undefined, 1000);
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it("returns the last failure when every mirror fails", async () => {
        vi.stubGlobal(
            "fetch",
            vi.fn((_url: string, init?: RequestInit) =>
                delayedResponse(5, 429, "", init?.signal),
            ),
        );

        const res = await cacheFetchFirst(["a", "b"], undefined, undefined, 10);
        expect(res.ok).toBe(false);
        expect(res.status).toBe(429);
    });
});
