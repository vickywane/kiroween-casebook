import fc from "fast-check";
import { describe, expect, it } from "vitest";

describe("test runner", () => {
  it("runs with jsdom and fast-check", () => {
    expect(document.body).toBeInTheDocument();
    fc.assert(fc.property(fc.integer(), (n) => n + 0 === n), { numRuns: 100 });
  });
});
