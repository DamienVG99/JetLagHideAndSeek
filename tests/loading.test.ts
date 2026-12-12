import { afterEach, expect, test, vi } from "vitest";

import { isLoading } from "@/lib/context";
import { whenIdle } from "@/lib/loading";

afterEach(() => {
    vi.useRealTimers();
    isLoading.set(false);
});

test("runs at once when nothing is loading", () => {
    const task = vi.fn();
    whenIdle("a", task);
    expect(task).toHaveBeenCalledOnce();
});

test("waits for the current job instead of dropping the task", () => {
    vi.useFakeTimers();
    isLoading.set(true);
    const first = vi.fn();
    const latest = vi.fn();
    whenIdle("a", first);
    whenIdle("a", latest);
    vi.runAllTimers();
    expect(latest).not.toHaveBeenCalled();

    isLoading.set(false);
    vi.runAllTimers();
    expect(first).not.toHaveBeenCalled();
    expect(latest).toHaveBeenCalledOnce();
});

test("waits again when another job starts first", () => {
    vi.useFakeTimers();
    isLoading.set(true);
    const refresh = vi.fn(() => isLoading.set(true));
    const zones = vi.fn(() => isLoading.set(true));
    whenIdle("refresh", refresh);
    whenIdle("zones", zones);

    isLoading.set(false);
    vi.runAllTimers();
    expect(refresh).toHaveBeenCalledOnce();
    expect(zones).not.toHaveBeenCalled();

    isLoading.set(false);
    vi.runAllTimers();
    expect(zones).toHaveBeenCalledOnce();
});
