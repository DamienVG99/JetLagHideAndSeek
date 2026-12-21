// Voorstellen om de site als app op het beginscherm te zetten: meldingen
// werken op iPhone alleen in de geïnstalleerde app, en een geïnstalleerde app
// wordt door de telefoon minder snel uit het geheugen gehaald.
import { atom } from "nanostores";

/** De installatie-uitleg is open. */
export const installOpen = atom(false);

type InstallEvent = Event & {
    prompt: () => Promise<void>;
    userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
};

/** Chrome/Android: de eigen installatieknop (alleen als de browser die geeft). */
export const installEvent = atom<InstallEvent | null>(null);

const DISMISSED = "installPromptDismissed";

export const isIos = () =>
    typeof navigator !== "undefined" &&
    (/iPad|iPhone|iPod/.test(navigator.userAgent) ||
        // iPadOS meldt zich als Mac, maar heeft een aanraakscherm
        (navigator.userAgent.includes("Macintosh") &&
            navigator.maxTouchPoints > 1));

export const isAndroid = () =>
    typeof navigator !== "undefined" && /Android/i.test(navigator.userAgent);

/** De site draait al als geïnstalleerde app (zonder adresbalk). */
export const isStandalone = () =>
    typeof window !== "undefined" &&
    (window.matchMedia("(display-mode: standalone)").matches ||
        window.matchMedia("(display-mode: fullscreen)").matches ||
        (navigator as Navigator & { standalone?: boolean }).standalone ===
            true);

/** Telefoon of tablet in een gewone browser: dan stellen we installeren voor. */
export const shouldSuggestInstall = () =>
    (isIos() || isAndroid()) &&
    !isStandalone() &&
    // Geautomatiseerde browsers (e2e) krijgen geen dialoog over de knoppen heen
    !navigator.webdriver;

/** Eén keer per bezoek (tabblad) vanzelf tonen; handmatig kan altijd. */
export const dismissedThisVisit = () => {
    try {
        return sessionStorage.getItem(DISMISSED) === "1";
    } catch {
        return false;
    }
};

export const openInstall = () => installOpen.set(true);

export const closeInstall = () => {
    installOpen.set(false);
    try {
        sessionStorage.setItem(DISMISSED, "1");
    } catch {
        // geen opslag: dan komt hij bij elke pagina weer
    }
};

/** Start de installatie van de browser zelf, waar die dat ondersteunt. */
export const installNow = async () => {
    const event = installEvent.get();
    if (!event) return false;
    await event.prompt();
    const { outcome } = await event.userChoice;
    installEvent.set(null);
    if (outcome === "accepted") installOpen.set(false);
    return outcome === "accepted";
};

if (typeof window !== "undefined") {
    window.addEventListener("beforeinstallprompt", (event) => {
        event.preventDefault();
        installEvent.set(event as InstallEvent);
    });
    window.addEventListener("appinstalled", () => {
        installEvent.set(null);
        installOpen.set(false);
    });
}
