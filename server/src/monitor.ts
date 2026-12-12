// Monitoring: status van de eigen Overpass-server en meldingen (webhook)
// bij nieuwe fouten van telefoons.

export type OverpassStatus = {
    /** Staat er een Overpass-adres ingesteld (OVERPASS_URL)? */
    configured: boolean;
    /** Antwoordt de server? */
    ok: boolean;
    /** Tijdstip (ISO) van de laatste dataset-update, als bekend. */
    dataTimestamp: string | null;
    /** Ruwe statusregels, bijvoorbeeld "Rate limit: 0". */
    status: string | null;
    /** Reden als de server niet antwoordt. */
    error: string | null;
    checkedAt: number;
};

const fetchText = async (url: string, timeoutMs: number) => {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return (await res.text()).trim();
};

/** Haalt de status en het updatetijdstip van een Overpass-server op. */
export const checkOverpass = async (
    baseUrl: string | undefined,
    timeoutMs = 5000,
): Promise<OverpassStatus> => {
    const checkedAt = Date.now();
    if (!baseUrl) {
        return {
            configured: false,
            ok: false,
            dataTimestamp: null,
            status: null,
            error: null,
            checkedAt,
        };
    }
    const base = baseUrl.replace(/\/+$/, "");
    try {
        const status = await fetchText(`${base}/api/status`, timeoutMs);
        // Tijdens de import geeft de server nog geen tijdstip.
        const stamp = await fetchText(`${base}/api/timestamp`, timeoutMs).catch(
            () => "",
        );
        const parsed = Date.parse(stamp);
        return {
            configured: true,
            ok: true,
            dataTimestamp: Number.isNaN(parsed)
                ? null
                : new Date(parsed).toISOString(),
            status: status.slice(0, 500),
            error: null,
            checkedAt,
        };
    } catch (error: any) {
        return {
            configured: true,
            ok: false,
            dataTimestamp: null,
            status: null,
            error: String(error?.message ?? error).slice(0, 200),
            checkedAt,
        };
    }
};

/**
 * Stuurt meldingen naar een webhook (bijvoorbeeld ntfy.sh of Uptime Kuma-push).
 * Meldingen worden gebundeld: hoogstens één bericht per `intervalMs`.
 */
export const createAlerter = (
    webhookUrl: string | undefined,
    { intervalMs = 5 * 60 * 1000 }: { intervalMs?: number } = {},
) => {
    let pending: string[] = [];
    let timer: NodeJS.Timeout | undefined;
    let lastSent = 0;

    const flush = async () => {
        timer = undefined;
        if (!webhookUrl || !pending.length) return;
        const lines = pending;
        pending = [];
        lastSent = Date.now();
        try {
            await fetch(webhookUrl, {
                method: "POST",
                headers: { "Content-Type": "text/plain; charset=utf-8" },
                body: `Jet Lag Hide and Seek: ${lines.length} nieuwe fout(en)\n${lines.join("\n")}`,
                signal: AbortSignal.timeout(10_000),
            });
        } catch (error: any) {
            console.warn("Melding versturen mislukt:", error?.message);
        }
    };

    return {
        enabled: Boolean(webhookUrl),
        /** Zet een melding klaar; wordt gebundeld verstuurd. */
        notify: (line: string) => {
            if (!webhookUrl) return;
            if (pending.length < 10) pending.push(line.slice(0, 200));
            if (timer) return;
            const wait = Math.max(0, lastSent + intervalMs - Date.now());
            timer = setTimeout(flush, wait);
            timer.unref();
        },
        /** Verstuurt wat klaarstaat meteen (voor tests en afsluiten). */
        flush,
        stop: () => {
            if (timer) clearTimeout(timer);
        },
    };
};
