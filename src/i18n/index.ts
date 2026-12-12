// Vertalingen: Engels is de brontaal (de teksten in de code), Nederlands
// staat in nl.json. De taal volgt de telefoon/browser (navigator.languages,
// hetzelfde als Accept-Language), tenzij in de opties iets anders gekozen is.
import nl from "./nl.json";

export type Locale = "en" | "nl";
export type LocaleChoice = Locale | "auto";

const CHOICE_KEY = "language";

export const localeChoice = (): LocaleChoice => {
    if (typeof localStorage === "undefined") return "auto";
    const stored = localStorage.getItem(CHOICE_KEY);
    return stored === "en" || stored === "nl" ? stored : "auto";
};

const detect = (): Locale => {
    if (typeof navigator === "undefined") return "en";
    const languages = navigator.languages?.length
        ? navigator.languages
        : [navigator.language];
    for (const language of languages) {
        const code = language?.toLowerCase().split("-")[0];
        if (code === "nl") return "nl";
        if (code === "en") return "en";
    }
    return "en";
};

const choice = localeChoice();
/** De taal van deze pagina; wisselen herlaadt de pagina. */
export const locale: Locale = choice === "auto" ? detect() : choice;

// Taal van de pagina (voor schermlezers en de browser)
if (typeof document !== "undefined") document.documentElement.lang = locale;

export const setLocaleChoice = (next: LocaleChoice) => {
    if (next === "auto") localStorage.removeItem(CHOICE_KEY);
    else localStorage.setItem(CHOICE_KEY, next);
    location.reload();
};

const dictionaries: Record<Locale, Record<string, string>> = { en: {}, nl };

/**
 * Vertaalt een (Engelse) brontekst. `{naam}` wordt vervangen door
 * params.naam. Onbekende teksten blijven zoals ze zijn.
 */
export const t = (text: string, params?: Record<string, unknown>): string => {
    let out = dictionaries[locale][text] ?? text;
    if (params) {
        for (const [key, value] of Object.entries(params)) {
            out = out.replaceAll(`{${key}}`, String(value));
        }
    }
    return out;
};

/** "1 card" / "3 cards" in de juiste taal. */
export const cardCount = (n: number) =>
    t(n === 1 ? "{n} card" : "{n} cards", { n });
