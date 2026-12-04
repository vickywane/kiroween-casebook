import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { placeFromIndictment } from "./text-place";

describe("placeFromIndictment", () => {
  it("reads a parish with its district", () => {
    assert.deepEqual(placeFromIndictment("stealing, on the 4th of February, at St. Mary, Newington, 26lbs. weight of soap"), { phrase: "St. Mary, Newington", kind: "parish" });
    assert.deepEqual(placeFromIndictment("breaking and entering the dwelling-house of X, at St. George, Hanover-square, and stealing"), { phrase: "St. George, Hanover-square", kind: "parish" });
  });
  it("reads a single-name parish", () => {
    assert.deepEqual(placeFromIndictment("stealing, on the 22nd of October, at Paddington, 6 spoons"), { phrase: "Paddington", kind: "parish" });
    assert.equal(placeFromIndictment("for stealing, at St. Pancras, 1 watch")?.phrase, "St. Pancras");
  });
  it("reads a street", () => {
    assert.deepEqual(placeFromIndictment("exposing for sale, in Newgate-market, 400 lbs. of beef"), { phrase: "Newgate-market", kind: "street" });
  });
  it("skips a shared saint's name with no district", () => {
    assert.equal(placeFromIndictment("burglariously breaking and entering the dwelling-house of X, at St. George, with intent to steal"), null);
    assert.equal(placeFromIndictment("stealing, at St. George the Martyr, in the dwelling-house of Henry"), null);
  });
  it("skips places of earlier convictions and courts", () => {
    assert.equal(placeFromIndictment("stealing a purse, having been convicted at Clerkenwell on April 24th, 1893."), null);
    assert.equal(placeFromIndictment("and to a previous conviction of felony at Marlborough Street Police-court"), null);
  });
  it("finds nothing in a charge without a place", () => {
    assert.equal(placeFromIndictment("for stealing a sovereign, the monies of Hugh Diamond, his master"), null);
  });
});
