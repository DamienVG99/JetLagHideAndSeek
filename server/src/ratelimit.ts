// Eenvoudige limiet per adres, in het geheugen (vast venster).

import type { IncomingMessage } from "node:http";

export type Limit = { max: number; windowMs: number };

export const createLimiter = (limit: Limit, now: () => number = Date.now) => {
    const hits = new Map<string, { count: number; reset: number }>();
    return {
        /** Telt een verzoek; false als de limiet bereikt is. */
        take(key: string) {
            const t = now();
            if (hits.size > 10_000) {
                for (const [k, v] of hits) if (t >= v.reset) hits.delete(k);
            }
            const entry = hits.get(key);
            if (!entry || t >= entry.reset) {
                hits.set(key, { count: 1, reset: t + limit.windowMs });
                return true;
            }
            if (entry.count >= limit.max) return false;
            entry.count++;
            return true;
        },
    };
};

/**
 * Adres van de client. Een client kan zelf X-Forwarded-For meesturen; de
 * proxy (Traefik) voegt het echte adres achteraan toe. Daarom tellen we
 * `trustedProxies` posities vanaf het einde, niet de eerste.
 */
export const clientAddress = (req: IncomingMessage, trustedProxies = 1) => {
    const forwarded = String(req.headers["x-forwarded-for"] ?? "")
        .split(",")
        .map((part) => part.trim())
        .filter(Boolean);
    if (trustedProxies > 0 && forwarded.length) {
        return forwarded[Math.max(0, forwarded.length - trustedProxies)];
    }
    return req.socket.remoteAddress ?? "";
};
