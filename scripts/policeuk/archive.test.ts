import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  categoryMap, MonthAggregator, NeighbourhoodIndex, parseCsvLine, slugify, streetHeader,
  type ArchiveSource, type Neighbourhood,
} from "./archive";
import { OUTCOME_GROUPS, outcomeGroup, UnknownValueError } from "./outcomes";

const FIXTURES = join(__dirname, "fixtures");
const categories = categoryMap(JSON.parse(readFileSync(join(FIXTURES, "crime-categories.json"), "utf8")));

// Two neighbourhoods side by side, one per force, with a shared edge at lon -0.10.
const CITY: Neighbourhood = {
  force: "city-of-london", id: "fle", name: "Fleet Street",
  boundary: [[51.51, -0.11], [51.51, -0.10], [51.52, -0.10], [51.52, -0.11]], centroid: { lat: 51.515, lon: -0.105 },
};
const MET: Neighbourhood = {
  force: "metropolitan", id: "E05000001", name: "A Met ward",
  boundary: [[51.51, -0.10], [51.51, -0.09], [51.52, -0.09], [51.52, -0.10]], centroid: { lat: 51.515, lon: -0.095 },
};
const index = new NeighbourhoodIndex([MET, CITY]);

function run(file: string, force: string, month = "2026-09") {
  const lines = readFileSync(join(FIXTURES, file), "utf8").split(/\r?\n/);
  const col = streetHeader(lines[0]);
  const agg = new MonthAggregator(month, index, categories, "2026-09");
  const src: ArchiveSource = { force, member: file, request: `fixture ${file}`, retrievedAt: "2026-12-04T00:00:00Z", sha256: "x", release: "2026-09" };
  for (const l of lines.slice(1)) if (l) agg.add(parseCsvLine(l), col, src);
  return { agg, rows: agg.finish("test") };
}

describe("parseCsvLine", () => {
  it("handles quoted commas and doubled quotes", () => {
    assert.deepEqual(parseCsvLine('a,"On or near ""Bank"", EC2",c'), ["a", 'On or near "Bank", EC2', "c"]);
    assert.deepEqual(parseCsvLine("a,,"), ["a", "", ""]);
  });
  it("accepts a byte-order mark before the header", () => {
    const col = streetHeader("\uFEFFCrime ID,Month,Reported by,Falls within,Longitude,Latitude,Location,LSOA code,LSOA name,Crime type,Last outcome category,Context");
    assert.equal(col["Crime ID"], 0);
  });
});

describe("outcome table", () => {
  it("maps every known value to a group", () => {
    assert.equal(outcomeGroup("Awaiting court outcome"), "charged");
    assert.equal(outcomeGroup("Offender given a drugs possession warning"), "out_of_court");
    assert.equal(outcomeGroup("Court result unavailable"), "unavailable");
    assert.equal(outcomeGroup(""), "none");
  });
  it("fails on a value that isn't in the table", () => {
    assert.throws(() => outcomeGroup("Offender sent to the moon"), UnknownValueError);
  });
});

describe("MonthAggregator", () => {
  const { agg, rows } = run("street-sample.csv", "city-of-london");
  const c = agg.counters;

  it("counts anti-social behaviour without an ID and never de-duplicates on an empty ID", () => {
    assert.equal(c.asb_without_id, 2);
    const asb = rows.find((r) => r.level === "neighbourhood" && r.category === "anti-social-behaviour")!;
    assert.equal(asb.count, 2);
    assert.equal(asb.outcome_none, 2);
  });

  it("counts a duplicated Crime ID once and reports whether the copies differ", () => {
    assert.deepEqual(c.duplicate_ids, ["dup1", "dup2"]);
    assert.equal(c.duplicates_identical, 1);
    assert.equal(c.duplicates_differing, 1);
  });

  it("counts rows outside every neighbourhood as unowned, not forced into the nearest", () => {
    assert.equal(c.unowned, 1);
  });

  it("reports rows with no location", () => {
    assert.equal(c.no_location, 1);
  });

  it("keeps a force's crime in the other force's neighbourhood and counts it", () => {
    assert.equal(c.owned_by_other_force, 1);
    const r = rows.find((x) => x.level === "neighbourhood" && x.neighbourhood === "E05000001")!;
    assert.equal(r.force, "city-of-london");
  });

  it("skips a row from another month", () => {
    assert.equal(c.wrong_month, 1);
  });

  it("street rows add up to neighbourhood totals, and outcome groups add up to each count", () => {
    for (const r of rows) {
      const sum = OUTCOME_GROUPS.reduce((s, g) => s + r[`outcome_${g}`], 0);
      assert.equal(sum, r.count, r.id);
      assert.equal(r.outcome_as_of, "2026-09");
    }
    const theft = rows.filter((r) => r.category === "other-theft" && r.neighbourhood === "fle");
    const street = theft.filter((r) => r.level === "street").reduce((s, r) => s + r.count, 0);
    assert.equal(street, theft.find((r) => r.level === "neighbourhood")!.count);
  });

  it("keys a street by force, rounded point and location text", () => {
    const r = rows.find((x) => x.level === "street" && x.category === "shoplifting")!;
    assert.equal(r.id, "policeuk:street:2026-09:city-of-london:51.514092,-0.107201:on-or-near-conference-exhibition-centre:shoplifting");
    assert.equal(slugify("On or near St. Paul's"), "on-or-near-st-paul-s");
  });

  it("fails on a crime type it can't map", () => {
    assert.throws(() => run("street-unknown-type.csv", "city-of-london"), UnknownValueError);
  });
});

describe("duplicate Crime IDs", () => {
  const { agg, rows } = run("street-duplicates.csv", "city-of-london");
  const c = agg.counters;
  const nb = (cat: string) => rows.find((r) => r.level === "neighbourhood" && r.category === cat)!;

  it("counts one crime listed twice once, keeping a real outcome over 'unavailable'", () => {
    const robbery = nb("robbery");
    assert.equal(robbery.count, 2);
    assert.equal(robbery.outcome_charged, 1, "up1 upgraded from 'Status update unavailable' to 'Suspect charged'");
    assert.equal(robbery.outcome_unavailable, 0, "a later 'unavailable' never replaces a real outcome");
    assert.equal(robbery.outcome_no_suspect, 1, "between two real outcomes the first is kept");
    assert.equal(c.duplicates_outcome_upgraded, 1);
    assert.equal(c.duplicates_differing, 3);
    assert.deepEqual(c.duplicate_ids, ["up1", "up1", "keep1"]);
  });

  it("counts the same ID under another crime type as a separate offence", () => {
    assert.equal(c.same_id_other_type, 1);
    assert.equal(nb("shoplifting").count, 1);
    assert.equal(nb("violent-crime").count, 1);
    assert.equal(c.counted, 4);
  });

  it("keeps street rows and outcome groups consistent after an upgrade", () => {
    for (const r of rows) assert.equal(OUTCOME_GROUPS.reduce((s, g) => s + r[`outcome_${g}`], 0), r.count, r.id);
  });
});

describe("BTP", () => {
  it("drops BTP rows outside London's neighbourhoods and keeps the rest as force btp", () => {
    const { agg, rows } = run("street-btp.csv", "btp");
    assert.equal(agg.counters.btp_outside_london, 1);
    assert.equal(agg.counters.counted, 1);
    assert.ok(rows.every((r) => r.force === "btp"));
  });
});
