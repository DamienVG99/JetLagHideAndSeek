import _ from "lodash";
import { toast } from "react-toastify";

import { CacheType } from "./types";

const determineQuestionCache = _.memoize(() => caches.open(CacheType.CACHE));
const determineZoneCache = _.memoize(() => caches.open(CacheType.ZONE_CACHE));
const determinePermanentCache = _.memoize(() =>
    caches.open(CacheType.PERMANENT_CACHE),
);

const inFlightFetches = new Map<string, Promise<Response>>();

export const determineCache = async (cacheType: CacheType) => {
    switch (cacheType) {
        case CacheType.CACHE:
            return await determineQuestionCache();
        case CacheType.ZONE_CACHE:
            return await determineZoneCache();
        case CacheType.PERMANENT_CACHE:
            return await determinePermanentCache();
    }
};

export const cacheFetch = async (
    url: string,
    loadingText?: string,
    cacheType: CacheType = CacheType.CACHE,
) => {
    try {
        const cache = await determineCache(cacheType);

        const cachedResponse = await cache.match(url);
        if (cachedResponse) {
            if (!cachedResponse.ok) {
                await cache.delete(url);
            } else {
                return cachedResponse.clone();
            }
        }

        const inflightKey = `${cacheType}:${url}`;
        const existingFetch = inFlightFetches.get(inflightKey);
        if (existingFetch) {
            const response = await existingFetch;
            return response.clone();
        }

        const fetchAndMaybeCache = async () => {
            const response = await fetch(url);
            if (response.ok) {
                await cache.put(url, response.clone());
            } else {
                await cache.delete(url);
            }
            return response;
        };

        const fetchPromise = fetchAndMaybeCache();
        inFlightFetches.set(inflightKey, fetchPromise);

        try {
            const response = await (loadingText
                ? toast.promise(fetchPromise, {
                      pending: loadingText,
                  })
                : fetchPromise);

            return response.clone();
        } finally {
            inFlightFetches.delete(inflightKey);
        }
    } catch (e) {
        console.log(e); // Probably a caches not supported error

        return fetch(url);
    }
};

/**
 * Fetch the same resource from several mirrors, returning the first successful
 * response. The first URL is tried immediately; every `hedgeDelayMs` (or as
 * soon as the current attempt fails) the next mirror is started in parallel.
 * Once one succeeds the others are aborted. The winning response is cached
 * under the first URL so later lookups hit the cache regardless of which
 * mirror answered.
 */
export const cacheFetchFirst = async (
    urls: string[],
    loadingText?: string,
    cacheType: CacheType = CacheType.CACHE,
    hedgeDelayMs: number = 5000,
    /**
     * Extra check on a 200 response. Some mirrors answer 200 with an error
     * page; those must neither win the race nor end up in the cache.
     */
    isValid: (response: Response) => Promise<boolean> = async () => true,
): Promise<Response> => {
    const check = (response: Response) =>
        isValid(response.clone()).catch(() => false);
    const [primaryUrl] = urls;
    let cache: Cache | null = null;
    try {
        cache = await determineCache(cacheType);
        for (const url of urls) {
            const cached = await cache.match(url);
            if (cached?.ok && (await check(cached))) return cached.clone();
            if (cached) await cache.delete(url);
        }
    } catch (e) {
        console.log(e); // Probably a caches not supported error
        cache = null;
    }

    const inflightKey = `${cacheType}:race:${primaryUrl}`;
    const existingFetch = inFlightFetches.get(inflightKey);
    if (existingFetch) return (await existingFetch).clone();

    const race = new Promise<Response>((resolve) => {
        const controllers: AbortController[] = [];
        let started = 0;
        let failed = 0;
        let settled = false;
        let lastFailure: Response | null = null;
        let timer: ReturnType<typeof setTimeout> | undefined;

        const finish = (response: Response) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            controllers.forEach((c) => c.abort());
            resolve(response);
        };

        const startNext = () => {
            if (settled || started >= urls.length) return;
            const url = urls[started++];
            const controller = new AbortController();
            controllers.push(controller);
            clearTimeout(timer);
            timer = setTimeout(startNext, hedgeDelayMs);

            fetch(url, { signal: controller.signal })
                .then(async (response) => {
                    if (response.ok && (await check(response))) {
                        controllers.splice(controllers.indexOf(controller), 1);
                        return finish(response);
                    }
                    lastFailure = response;
                    throw new Error(`${response.status}`);
                })
                .catch(() => {
                    if (settled) return;
                    failed++;
                    if (failed >= urls.length) {
                        finish(
                            lastFailure ??
                                new Response(null, {
                                    status: 503,
                                    statusText: "All Overpass servers failed",
                                }),
                        );
                    } else {
                        startNext();
                    }
                });
        };

        startNext();
    }).then(async (response) => {
        if (response.ok && cache) {
            await cache.put(primaryUrl, response.clone());
        }
        return response;
    });

    inFlightFetches.set(inflightKey, race);
    try {
        const response = await (loadingText
            ? toast.promise(race, { pending: loadingText })
            : race);
        return response.clone();
    } finally {
        inFlightFetches.delete(inflightKey);
    }
};

export const clearCache = async (cacheType: CacheType = CacheType.CACHE) => {
    try {
        const cache = await determineCache(cacheType);
        await cache.keys().then((keys) => {
            keys.forEach((key) => {
                cache.delete(key);
            });
        });
    } catch (e) {
        console.log(e); // Probably a caches not supported error
    }
};
