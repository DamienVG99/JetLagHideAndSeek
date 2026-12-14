// Stilstaan herkennen voor het vooraf zoeken van haltes. GPS-ruis (zeker
// binnen of tussen hoge gebouwen) schommelt makkelijk 30-80 m: met een vaste
// drempel van 25 m begon de teller steeds opnieuw en kwam hij nooit op 2 minuten.

export const STILL_MIN_RADIUS_M = 25;
export const STILL_MAX_RADIUS_M = 100;

/** Hoe ver de positie mag schommelen en toch "stilstaan" heten: de nauwkeurigheid van de telefoon, tussen 25 en 100 m. */
export const stillRadius = (accuracy: number | null | undefined) =>
    Math.min(
        STILL_MAX_RADIUS_M,
        Math.max(
            STILL_MIN_RADIUS_M,
            Number.isFinite(accuracy) ? (accuracy as number) : 0,
        ),
    );

/** Heeft de verstopper zich echt verplaatst sinds het ankerpunt? */
export const hasMoved = (
    distanceM: number,
    accuracyNow: number | null | undefined,
    accuracyAnchor: number | null | undefined,
) =>
    distanceM > Math.max(stillRadius(accuracyNow), stillRadius(accuracyAnchor));

export const MAX_PREFETCH_TRIES = 3;
export const PREFETCH_RETRY_MS = 60_000;
