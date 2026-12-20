// Voorbeeld van een weer-vraag op de kaart, voordat hij gesteld is: de zoekers
// zien de zone voor "hoger" of "lager" en kiezen daarna of ze de vraag stellen.
import { atom } from "nanostores";

export type WeatherPreview = {
    metric: string;
    grid: [number, number, number][];
    /** Gemeten waarde op de plek van de zoekers. */
    value: number;
    at?: [number, number];
    values: Record<string, number>;
    higher: boolean;
};

export const weatherPreview = atom<WeatherPreview | null>(null);
