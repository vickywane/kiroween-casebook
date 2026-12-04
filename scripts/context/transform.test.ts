import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { assertJoin, checkFeatures, IMD_COLUMNS, imdHeader, imdRow, joinRate } from "./transform";

const header = ["\uFEFF" + IMD_COLUMNS.lsoa_code, IMD_COLUMNS.lsoa_name, IMD_COLUMNS.lad_code, IMD_COLUMNS.lad_name,
  "Index of Multiple Deprivation (IMD) Score", IMD_COLUMNS.imd_rank, IMD_COLUMNS.imd_decile, "Crime Score", IMD_COLUMNS.population]
  .map((c) => (c.includes(",") ? `"${c}"` : c)).join(",");

describe("IMD", () => {
  const h = imdHeader(header);
  it("finds columns by exact name and reads a row", () => {
    const r = imdRow('E01000001,City of London 001A,E09000001,City of London,8.742,26525,8,-2.22,1795', h);
    assert.deepEqual(r, { lsoa_code: "E01000001", lsoa_name: "City of London 001A", lad_code: "E09000001", lad_name: "City of London", imd_rank: 26525, imd_decile: 8, population: 1795 });
  });
  it("never keeps the Crime domain", () => {
    const r = imdRow('E01000001,A,E09000001,B,1,2,3,-2.22,4', h);
    assert.ok(!Object.keys(r).some((k) => /crime/i.test(k)));
  });
  it("fails on a bad decile or a missing column", () => {
    assert.throws(() => imdRow('E01000001,A,E09000001,B,1,2,11,0,4', h));
    assert.throws(() => imdHeader("LSOA code (2021),Something else"));
  });
});

describe("joins", () => {
  it("measures and asserts the join rate", () => {
    const j = joinRate(["E01000001", "E01000002"], new Set(["E01000001"]));
    assert.equal(j.rate, 0.5);
    assert.deepEqual(j.missing, ["E01000002"]);
    assert.throws(() => assertJoin("t", j));
    assert.doesNotThrow(() => assertJoin("t", joinRate(["E01000001"], new Set(["E01000001"]))));
  });
});

describe("checkFeatures", () => {
  const sq = (lon: number, lat: number) => [[[lon, lat], [lon + 0.01, lat], [lon + 0.01, lat + 0.01], [lon, lat + 0.01], [lon, lat]]];
  it("accepts closed polygons inside London", () => {
    const r = checkFeatures([{ properties: { c: "A" }, geometry: { type: "Polygon", coordinates: sq(-0.1, 51.5) } }], "c");
    assert.deepEqual(r.problems, []);
  });
  it("flags duplicates, points outside London and non-polygons", () => {
    const r = checkFeatures([
      { properties: { c: "A" }, geometry: { type: "Polygon", coordinates: sq(-0.1, 51.5) } },
      { properties: { c: "A" }, geometry: { type: "Polygon", coordinates: sq(-2.2, 53.4) } },
      { properties: { c: "B" }, geometry: { type: "Point", coordinates: [0, 51.5] } },
    ], "c");
    assert.equal(r.problems.length, 3);
  });
});
