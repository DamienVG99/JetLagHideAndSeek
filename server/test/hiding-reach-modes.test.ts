import assert from "node:assert/strict";
import { test } from "node:test";
import { modesFromStopFilters } from "../src/hiding-reach.ts";

test("haltesoorten uit de lobby worden soorten vervoer", () => {
    assert.equal(modesFromStopFilters(["[highway=bus_stop]"]), 8);
    assert.equal(modesFromStopFilters(["[railway=halt]"]), 4);
    assert.equal(modesFromStopFilters(["[railway=tram_stop]"]), 1);
    assert.equal(modesFromStopFilters(["[railway=station]"]), 6);
    assert.equal(modesFromStopFilters(["[railway=station][subway=yes]"]), 2);
    assert.equal(
        modesFromStopFilters(["[railway=halt]", "[amenity=ferry_terminal]"]),
        20,
    );
    assert.equal(modesFromStopFilters([]), 31);
});
