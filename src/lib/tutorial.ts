// Stand van de interactieve tutorial: welk onderwerp loopt, welke stap, en
// welke onderwerpen al klaar zijn. De inhoud staat in tutorial-topics.ts.
import { persistentAtom } from "@nanostores/persistent";
import { useStore } from "@nanostores/react";
import { atom } from "nanostores";

const json = { encode: JSON.stringify, decode: JSON.parse };

/** Lopend onderwerp en stap; null = tutorial dicht. */
export const tutorialRun = atom<{ topic: string; step: number } | null>(null);
/** Toont het keuzemenu van de tutorial. */
export const tutorialMenu = atom(false);
/** Onderwerpen die de speler heeft afgerond (per toestel bewaard). */
export const tutorialDone = persistentAtom<string[]>("tutorialDone", [], json);
/**
 * Bij de eerste keer vraagt de app of de speler een rondleiding wil. Daarna
 * niet meer ("showTutorials" bestond al in de oude tutorial).
 */
export const showTutorial = persistentAtom<boolean>(
    "showTutorials",
    true,
    json,
);

export const startTutorial = (topic: string, step = 0) => {
    tutorialMenu.set(false);
    tutorialRun.set({ topic, step });
};

export const openTutorialMenu = () => {
    tutorialRun.set(null);
    tutorialMenu.set(true);
};

export const closeTutorial = () => {
    tutorialRun.set(null);
    tutorialMenu.set(false);
    showTutorial.set(false);
};

export const markTutorialDone = (topic: string) => {
    const done = tutorialDone.get();
    if (!done.includes(topic)) tutorialDone.set([...done, topic]);
};

/** Plekken in de app die de tutorial open of dicht kan zetten. */
export type TutorialOpenKey = "left-sidebar" | "right-sidebar" | "place-picker";

/** Welke plekken de huidige stap open wil hebben (null = niets bepaald). */
export const tutorialOpen = atom<TutorialOpenKey[] | null>(null);

/**
 * Voor een paneel dat de tutorial moet kunnen openen: geeft `true`/`false`
 * zolang de huidige stap iets bepaalt, anders de eigen waarde van het paneel.
 */
export function useTutorialOpen<T>(
    key: TutorialOpenKey,
    value: T,
    open: T = true as T,
    closed: T = false as T,
): T {
    const keys = useStore(tutorialOpen);
    if (keys === null) return value;
    return keys.includes(key) ? open : closed;
}
