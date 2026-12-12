import { isLoading } from "./context";

const waiting = new Map<string, () => void>();

/**
 * Voert `task` meteen uit als er niets laadt, anders zodra het lopende werk
 * klaar is. Eerder werd een verversing die binnenkwam terwijl iets anders
 * bezig was gewoon overgeslagen; op de telefoon van de verstopper (GPS-stappen,
 * updates van de server) bleven kaart en haltes daardoor oud of leeg. Per
 * sleutel wacht alleen de nieuwste taak.
 *
 * `task` moet `isLoading` bij de start meteen (synchroon) op true zetten.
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
        // Eerst de updates van het afgeronde werk laten landen.
        if (next) setTimeout(() => whenIdle(key, next), 0);
    });
};
