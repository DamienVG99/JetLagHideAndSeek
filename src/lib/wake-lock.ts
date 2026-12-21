// Scherm aan houden tijdens een lopend spel: een webapp kan geen GPS op de
// achtergrond krijgen, dus de locatie komt alleen door zolang het scherm aan is.
import { persistentAtom } from "@nanostores/persistent";

/** Optie "scherm aan houden tijdens het spel" (standaard aan). */
export const keepScreenOn = persistentAtom<boolean>("keepScreenOn", true, {
    encode: JSON.stringify,
    decode: JSON.parse,
});

type Sentinel = { release: () => Promise<void> };

let sentinel: Sentinel | null = null;
let wanted = false;

export const wakeLockSupported = () =>
    typeof navigator !== "undefined" && "wakeLock" in navigator;

const acquire = async () => {
    if (!wakeLockSupported() || sentinel) return;
    if (document.visibilityState !== "visible") return;
    try {
        const lock = await (
            navigator as Navigator & {
                wakeLock: { request: (type: "screen") => Promise<Sentinel> };
            }
        ).wakeLock.request("screen");
        sentinel = lock;
        (lock as unknown as EventTarget).addEventListener?.("release", () => {
            if (sentinel === lock) sentinel = null;
        });
        // Is de wens intussen vervallen, laat dan direct los.
        if (!wanted || !keepScreenOn.get()) await release();
    } catch {
        // geweigerd (bijv. weinig batterij): geen ramp
    }
};

const release = async () => {
    const lock = sentinel;
    sentinel = null;
    try {
        await lock?.release();
    } catch {
        // al losgelaten
    }
};

/** Zet het vasthouden aan of uit; wordt ook herhaald na terugkeer in de app. */
export const setWakeLockWanted = (value: boolean) => {
    wanted = value;
    if (wanted && keepScreenOn.get()) void acquire();
    else void release();
};

if (typeof document !== "undefined") {
    // De browser laat de lock los als de app naar de achtergrond gaat.
    document.addEventListener("visibilitychange", () => {
        if (
            document.visibilityState === "visible" &&
            wanted &&
            keepScreenOn.get()
        ) {
            void acquire();
        }
    });
    keepScreenOn.listen((on) => setWakeLockWanted(wanted && on));
}
