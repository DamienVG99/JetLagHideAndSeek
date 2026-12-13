import * as turf from "@turf/turf";
import { expect, test } from "vitest";

import { questionLabel, shortQuestionName } from "@/lib/question-label";
import { matchingStations, stationZones } from "@/maps/questions/stations";

const station = (id: number, name: string, lng: number, lat: number) =>
    turf.point([lng, lat], { id: `node/${id}`, name });

const stations = [
    station(1, "Alpha", 5.0, 52.0),
    station(2, "Apple", 5.1, 52.0),
    station(3, "Beta", 5.2, 52.0),
    station(4, "Delta5", 5.3, 52.0),
];
const ids = (list: { properties: any }[]) => list.map((x) => x.properties.id);

test("same first letter: stations with and without the same letter", () => {
    const base = { type: "same-first-letter-station" as const };
    expect(
        ids(matchingStations(stations, stations[0], { ...base, same: true })),
    ).toEqual(["node/1", "node/2"]);
    expect(
        ids(matchingStations(stations, stations[0], { ...base, same: false })),
    ).toEqual(["node/3", "node/4"]);
});

test("same length compares with the name of the seekers' station", () => {
    const base = { type: "same-length-station" as const, same: true };
    expect(
        ids(
            matchingStations(stations, stations[0], {
                ...base,
                lengthComparison: "same",
            }),
        ),
    ).toEqual(["node/1", "node/2"]);
    expect(
        ids(
            matchingStations(stations, stations[0], {
                ...base,
                lengthComparison: "shorter",
            }),
        ),
    ).toEqual(["node/3"]);
    expect(
        ids(
            matchingStations(stations, stations[0], {
                ...base,
                lengthComparison: "longer",
            }),
        ),
    ).toEqual(["node/4"]);
});

test("same train line uses the stations on the line", () => {
    const base = { type: "same-train-line" as const };
    expect(
        ids(
            matchingStations(
                stations,
                stations[0],
                { ...base, same: true },
                [1, 3],
            ),
        ),
    ).toEqual(["node/1", "node/3"]);
    expect(
        ids(
            matchingStations(
                stations,
                stations[0],
                { ...base, same: false },
                [1, 3],
            ),
        ),
    ).toEqual(["node/2", "node/4"]);
});

test("a hiding zone of 500 m reaches 500 m, not 250 m or 1 km", () => {
    const zone = stationZones([stations[0]], 500, "meters") as any;
    const [lng, lat] = turf.getCoord(stations[0]);
    const at = (meters: number) =>
        turf.destination([lng, lat], meters / 1000, 90, {
            units: "kilometers",
        });
    expect(turf.booleanPointInPolygon(at(450), zone)).toBe(true);
    expect(turf.booleanPointInPolygon(at(550), zone)).toBe(false);
    expect(stationZones([], 500, "meters")).toBe(false);
});

test("question labels in the game bar", () => {
    expect(questionLabel("measuring", { type: "airport" })).toBe(
        "Commercial Airport",
    );
    expect(questionLabel("matching", { type: "cinema" })).toBe("Cinema");
    expect(questionLabel("measuring", { type: "rail-measure" })).toBe(
        "Train Station",
    );
    expect(questionLabel("radius", {})).toBe("");
    expect(shortQuestionName("Aquarium Question (Small+Medium Games)")).toBe(
        "Aquarium",
    );
});

test("vetoed questions are left out, with a stable key", async () => {
    const { gameState, vetoedQuestionKeys, withoutVetoed } = await import(
        "@/lib/game-core"
    );
    gameState.set({
        round: { asked: [{ key: 2, vetoed: true }, { key: 3 }] },
    } as any);
    expect(vetoedQuestionKeys.get()).toBe("2");
    expect(withoutVetoed([{ key: 1 }, { key: 2 }, { key: 3 }])).toEqual([
        { key: 1 },
        { key: 3 },
    ]);
    gameState.set(null);
    expect(withoutVetoed([{ key: 2 }])).toEqual([{ key: 2 }]);
});

test("train line query follows routes, not the network name", async () => {
    const { trainLineQuery } = await import("@/maps/api/overpass");
    const query = trainLineQuery("123");
    expect(query).toContain("node(123)");
    expect(query).toContain("route~");
    expect(query).toContain("stop_area");
    expect(query).not.toContain("network");
});
