import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  candidatesByMonth, cellCount, chooseMonths, lsoaResources, normaliseCategory, parseHeader, splitLine,
  UnknownCategoryError, type Resource,
} from "./transform";

const res = (id: string, updatedAt: string, title = "MPS LSOA Level Crime.csv"): Resource => ({ id, title, url: `u/${id}`, updatedAt, size: 1 });

describe("parseHeader", () => {
  it("strips a byte-order mark and maps month columns by name, in any order", () => {
    const h = parseHeader("\uFEFFLSOA Code,LSOA Name,Borough,Major Category,Minor Category,201903,201901,201902\r");
    assert.equal(h.lsoa, 0);
    assert.equal(h.layout, "major-minor");
    assert.deepEqual([...h.months], [[5, "2019-03"], [6, "2019-01"], [7, "2019-02"]]);
  });
  it("reads the newer Group/SubGroup layout", () => {
    const h = parseHeader("LSOA Code,LSOA Name,Borough,Group,SubGroup,202411");
    assert.equal(h.layout, "group-subgroup");
    assert.equal(h.minor, 4);
  });
  it("fails on a column it doesn't know", () => {
    assert.throws(() => parseHeader("LSOA Code,LSOA Name,Borough,Major Category,Minor Category,Refreshed Date,202001"));
  });
});

describe("lines and cells", () => {
  it("keeps a quoted category with a comma in it", () => {
    assert.equal(splitLine('E01000007,X 015A,E09000002,PUBLIC ORDER OFFENCES,"PUBLIC FEAR, ALARM OR DISTRESS",3')[4], "PUBLIC FEAR, ALARM OR DISTRESS");
  });
  it("treats an empty cell as 0 and fails on a bad one", () => {
    assert.equal(cellCount("", "t"), 0);
    assert.equal(cellCount("12", "t"), 12);
    assert.throws(() => cellCount("1.5", "t"));
    assert.throws(() => cellCount("-1", "t"));
  });
});

describe("categories", () => {
  it("joins burglary wordings and marks the series break", () => {
    for (const w of ["BURGLARY IN A DWELLING", "DOMESTIC BURGLARY", "BURGLARY - RESIDENTIAL", "RES BURGLARY OF A HOME"]) {
      const c = normaliseCategory("BURGLARY", w);
      assert.equal(c.normalised, "RESIDENTIAL BURGLARY");
      assert.ok(c.seriesBreak);
    }
  });
  it("joins punctuation variants", () => {
    assert.equal(
      normaliseCategory("PUBLIC ORDER OFFENCES", "PUBLIC FEAR ALARM OR DISTRESS").normalised,
      normaliseCategory("PUBLIC ORDER OFFENCES", "PUBLIC FEAR, ALARM OR DISTRESS").normalised,
    );
  });
  it("fails on an unknown minor category, or a known one under the wrong major", () => {
    assert.throws(() => normaliseCategory("THEFT", "THEFT OF A DRAGON"), UnknownCategoryError);
    assert.throws(() => normaliseCategory("ROBBERY", "SHOPLIFTING"), UnknownCategoryError);
  });
});

describe("choosing a file per month", () => {
  const old = res("old", "2026-05-05T00:00:00Z", "MPS LSOA Level Crime (Historical).csv");
  const newer = res("new", "2026-06-01T00:00:00Z");
  const cands = candidatesByMonth([
    { resource: old, months: ["2024-01", "2024-02", "2024-03", "2024-04", "2024-05"] },
    { resource: newer, months: ["2024-04", "2024-05", "2024-06", "2024-07"] },
  ]);
  const full = (ms: string[], v = 70000) => new Map(ms.map((m) => [m, v]));

  it("uses the newest file for an overlapping month", () => {
    const totals = new Map([
      ["old", full(["2024-01", "2024-02", "2024-03", "2024-04", "2024-05"])],
      ["new", full(["2024-04", "2024-05", "2024-06", "2024-07"], 70010)],
    ]);
    const c = chooseMonths(cands, totals);
    assert.equal(c.find((x) => x.month === "2024-05")!.resource.id, "new");
    assert.equal(c.find((x) => x.month === "2024-01")!.resource.id, "old");
  });

  it("rejects a stub month when another file has it in full", () => {
    const n = full(["2024-04", "2024-05", "2024-06", "2024-07"]);
    n.set("2024-04", 50);
    const totals = new Map([["old", full(["2024-01", "2024-02", "2024-03", "2024-04", "2024-05"])], ["new", n]]);
    const c = chooseMonths(cands, totals).find((x) => x.month === "2024-04")!;
    assert.equal(c.resource.id, "old");
    assert.equal(c.rejectedStubs[0].id, "new");
  });

  it("fails when no file has a stub month in full", () => {
    const n = full(["2024-04", "2024-05", "2024-06", "2024-07"]);
    n.set("2024-06", 50);
    const totals = new Map([["old", full(["2024-01", "2024-02", "2024-03", "2024-04", "2024-05"])], ["new", n]]);
    assert.throws(() => chooseMonths(cands, totals), /2024-06/);
  });
});

describe("lsoaResources", () => {
  it("keeps LSOA CSVs only, newest first, by check_timestamp", () => {
    const r = lsoaResources({
      resources: {
        a: { title: "MPS LSOA Level Crime.csv", format: "csv", url: "x", check_timestamp: "2026-01-01" },
        b: { title: "MPS Ward Level Crime.csv", format: "csv", url: "x", check_timestamp: "2026-02-01" },
        c: { title: "MPS LSOA Level Crime (Historical).csv", format: "csv", url: "x", check_timestamp: "2026-03-01" },
      },
    });
    assert.deepEqual(r.map((x) => x.id), ["c", "a"]);
  });
});
