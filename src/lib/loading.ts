import { isLoading } from "./context";

const waiting = new Map<string, () => void>();

/**
 * Runs `task` now when nothing is loading, otherwise as soon as the current
 * job is done. Before, a refresh that came in while another one (or the
 * hiding zones) was busy was simply dropped, so on the hider's phone, where
 * GPS steps and server updates keep coming, the map and the stops could stay
 * stale or never appear. Per key only the latest task waits.
 *
 * `task` must set `isLoading` to true synchronously when it starts.
 */
export const whenIdle = (key: string, task: () => void) => {
    if (!isLoading.get()) {
        waiting.delete(key);
        task();
        return;
    }
    const alreadyWaiting = waiting.has(key);
    waiting.set(key, task);
    if (alreadyWaiting) return;

    const unbind = isLoading.listen((loading) => {
        if (loading) return;
        unbind();
        const next = waiting.get(key);
        waiting.delete(key);
        // Let the finished job's own updates settle first.
        if (next) setTimeout(() => whenIdle(key, next), 0);
    });
};
