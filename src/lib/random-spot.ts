// Foto-vraag "willekeurige plek": de server loot richting, afstand en
// kijkrichting; de app rekent daaruit de plek uit, vanaf de halte van het
// verstopgebied.
import * as turf from "@turf/turf";

import { t } from "@/i18n";

export type RandomSpot = {
    /** 1 = N, 2 = NE, ... 8 = NW. */
    direction: number;
    steps: number;
    unit: "meters" | "feet";
    meters: number;
    /** Kijkrichting, dezelfde codes. */
    facing: number;
};

/** Kompasrichting bij een code 1-8, in graden (N = 0). */
export const spotBearing = (code: number) => ((code - 1) * 45) % 360;

export const spotCompass = (code: number) =>
    ["N", "NE", "E", "SE", "S", "SW", "W", "NW"][(code - 1) % 8];

/** De plek zelf: de halte, `meters` ver in de geloote richting. */
export const spotPoint = (
    stop: { lat: number; lng: number },
    spot: RandomSpot,
): [number, number] => {
    if (spot.meters <= 0) return [stop.lat, stop.lng];
    const [lng, lat] = turf.destination(
        [stop.lng, stop.lat],
        spot.meters / 1000,
        spotBearing(spot.direction),
        { units: "kilometers" },
    ).geometry.coordinates;
    return [lat, lng];
};

/** Eén zin voor de verstopper: waar je heen moet en waarheen je kijkt. */
export const describeSpot = (spot: RandomSpot) =>
    spot.meters > 0
        ? t(
              "Walk {steps} × 100 {unit} {direction} from your station (about {meters} m), take the photo facing {facing}.",
              {
                  steps: spot.steps,
                  unit: spot.unit === "feet" ? t("feet") : t("meters"),
                  direction: spotCompass(spot.direction),
                  meters: spot.meters,
                  facing: spotCompass(spot.facing),
              },
          )
        : t("Take the photo at your station, facing {facing}.", {
              facing: spotCompass(spot.facing),
          });
