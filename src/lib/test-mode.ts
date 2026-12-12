// Testmodus: alleen voor het testen van de app, niet in de lobby te vinden.
// Aan met ?mode=test in de URL, uit met ?mode=normal (of de knop in de app).
// Blijft op dit toestel bewaard tot hij uit gaat.
//
// In de testmodus kan een speler een gesimuleerde locatie kiezen. De app
// vervangt dan de GPS van de browser (navigator.geolocation), zodat alles wat
// de positie gebruikt (vragen, delen met de server, endgame, vastzetten op een
// halte, "volg mij") die locatie krijgt. Buiten de testmodus wordt
// navigator.geolocation nooit aangeraakt.
import { persistentAtom } from "@nanostores/persistent";

const bool = { encode: String, decode: (v: string) => v === "true" };

export const testMode = persistentAtom<boolean>("testMode", false, bool);

export type SimulatedLocation = { lat: number; lng: number } | null;

/** Gesimuleerde locatie (testmodus); null = echte GPS. */
export const simulatedLocation = persistentAtom<SimulatedLocation>(
    "testLocation",
    null,
    { encode: JSON.stringify, decode: JSON.parse },
);

/** Leest ?mode=test / ?mode=normal en haalt de parameter uit de URL. */
export const applyTestModeFromUrl = () => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const mode = params.get("mode");
    if (mode === null) return;
    if (mode === "test") testMode.set(true);
    else if (mode === "normal" || mode === "off") stopTestMode();
    params.delete("mode");
    const rest = params.toString();
    window.history.replaceState(
        null,
        "",
        window.location.pathname +
            (rest ? `?${rest}` : "") +
            window.location.hash,
    );
};

export const stopTestMode = () => {
    simulatedLocation.set(null);
    testMode.set(false);
    // Weer de echte GPS: de vervanging pas na herladen weg.
    if (shimInstalled && typeof window !== "undefined")
        window.location.reload();
};

const simulating = () => testMode.get() && simulatedLocation.get() !== null;

const fakePosition = (): GeolocationPosition => {
    const { lat, lng } = simulatedLocation.get()!;
    const coords = {
        latitude: lat,
        longitude: lng,
        accuracy: 5,
        altitude: null,
        altitudeAccuracy: null,
        heading: null,
        speed: null,
    };
    return {
        coords: { ...coords, toJSON: () => coords },
        timestamp: Date.now(),
        toJSON: () => ({ coords, timestamp: Date.now() }),
    } as GeolocationPosition;
};

let shimInstalled = false;

/**
 * Vervangt navigator.geolocation door een versie die de gesimuleerde locatie
 * geeft zolang die gekozen is, en anders de echte GPS doorgeeft. Alleen in de
 * testmodus.
 */
const installGeolocationShim = () => {
    if (shimInstalled || typeof navigator === "undefined") return;
    const real = navigator.geolocation;
    if (!real) return;
    shimInstalled = true;

    type Watcher = {
        success: PositionCallback;
        error?: PositionErrorCallback | null;
        realId: number;
    };
    const watchers = new Map<number, Watcher>();
    let nextId = 1;

    const emit = () => {
        if (!simulating()) return;
        for (const w of watchers.values()) w.success(fakePosition());
    };
    simulatedLocation.listen(emit);
    // Levensteken, zodat de positie nooit "oud" wordt.
    setInterval(emit, 20_000);

    const shim: Geolocation = {
        getCurrentPosition(success, error, options) {
            if (simulating()) {
                setTimeout(() => success(fakePosition()), 0);
                return;
            }
            real.getCurrentPosition(success, error, options);
        },
        watchPosition(success, error, options) {
            const id = nextId++;
            const realId = real.watchPosition(
                (pos) => {
                    if (!simulating()) success(pos);
                },
                (err) => {
                    if (!simulating()) error?.(err);
                },
                options,
            );
            watchers.set(id, { success, error, realId });
            if (simulating()) setTimeout(() => success(fakePosition()), 0);
            return id;
        },
        clearWatch(id) {
            const w = watchers.get(id);
            if (!w) return;
            real.clearWatch(w.realId);
            watchers.delete(id);
        },
    };
    Object.defineProperty(navigator, "geolocation", {
        configurable: true,
        get: () => shim,
    });
};

// Zo vroeg mogelijk: voordat de app een GPS-watch start.
if (typeof window !== "undefined") {
    applyTestModeFromUrl();
    if (testMode.get()) installGeolocationShim();
}
