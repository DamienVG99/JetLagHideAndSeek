// Testmodus: alleen voor het testen van de app, niet in de lobby te vinden.
// Aan met ?mode=test in de URL, uit met ?mode=normal (of de knop in de app).
// Blijft op dit toestel bewaard tot hij uit gaat.
import { persistentAtom } from "@nanostores/persistent";

const bool = { encode: String, decode: (v: string) => v === "true" };

export const testMode = persistentAtom<boolean>("testMode", false, bool);

/** Testmodus: zoekers verbergen op de kaart van het verstopteam. */
export const hideSeekers = persistentAtom<boolean>(
    "testHideSeekers",
    false,
    bool,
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
    testMode.set(false);
    hideSeekers.set(false);
};
