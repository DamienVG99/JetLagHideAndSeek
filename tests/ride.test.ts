import { expect, test } from "vitest";

import { ride, simulatedLocation, testMode } from "@/lib/test-mode";

test("uitstappen in de testmodus: gesimuleerde locatie blijft bij het voertuig", () => {
    testMode.set(true);
    simulatedLocation.set({ lat: 52, lng: 5 });
    ride.set({ id: "v", label: "Trein", lat: 52.1, lng: 5.1 });
    // Het voertuig rijdt door; de laatste plek telt
    ride.set({ id: "v", label: "Trein", lat: 52.3, lng: 5.4 });
    ride.set(null);
    expect(simulatedLocation.get()).toEqual({ lat: 52.3, lng: 5.4 });
});

test("zonder testmodus blijft de gesimuleerde locatie ongemoeid", () => {
    testMode.set(false);
    simulatedLocation.set({ lat: 52, lng: 5 });
    ride.set({ id: "v", label: "Bus", lat: 52.5, lng: 5.5 });
    ride.set(null);
    expect(simulatedLocation.get()).toEqual({ lat: 52, lng: 5 });
    simulatedLocation.set(null);
});
