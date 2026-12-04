import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { matchPetition, normName, sameGiven, type PetitionKey, type TrialPeople } from "./match";

const trial = (trial_id: string, date: string, defendants: (string | null)[], aliases: string[][] = []): TrialPeople => ({
  trial_id, date, people: defendants.map((name, i) => ({ role: "defendant", name, aliases: aliases[i] ?? [] })),
});
const p = (o: Partial<PetitionKey>): PetitionKey => ({ dp_id: "jrc1", given: "Ruth", surname: "Mercer", aliases: "", trial_date: "1784-01-14", ...o });

const trials = [
  trial("t17840114-1", "1784-01-14", ["Ruth Mercer"]),
  trial("t17840114-2", "1784-01-14", ["John Smith", null]),
  trial("t17840114-3", "1784-01-14", ["Mary Smith"]),
  trial("t17840114-4", "1784-01-14", ["William Moore"], [["RANSMORE"]]),
  trial("t17840114-5", "1784-01-14", ["Peter MacCarthy"]),
  trial("t17840225-1", "1784-02-25", ["Ann Jones"]),
  trial("t17850629-1", "1785-06-29", ["Margaret Wood"]),
  trial("t17850629-2", "1785-06-29", ["Thomas Proctor"], [["JOSEPH FRANCE"]]),
  trial("t17850629-3", "1785-06-29", ["Michael Walker", "John Cox"]),
  trial("t17850629-4", "1785-06-29", ["Lewis Bonnevento"]),
  trial("t17860101-1", "1786-01-01", ["John Hart"]),
  trial("t17860101-2", "1786-01-01", ["John Hart"]),
];
const byDate = new Map<string, TrialPeople[]>();
for (const t of trials) (byDate.get(t.date) ?? byDate.set(t.date, []).get(t.date)!).push(t);
const sessions = [...byDate.keys()].sort();

describe("normName", () => {
  it("folds case, punctuation and Mc/Mac", () => {
    assert.equal(normName("McCarthy"), normName("MacCarthy"));
    assert.equal(normName("O'Brien,"), "o brien");
  });
});

describe("matchPetition", () => {
  it("links on exact date and surname", () => {
    assert.deepEqual(matchPetition(p({}), byDate, sessions), { trial_id: "t17840114-1", method: "exact_date_surname", note: null });
  });
  it("uses the given name only to break a tie", () => {
    const m = matchPetition(p({ given: "Mary", surname: "Smith" }), byDate, sessions);
    assert.equal(m.trial_id, "t17840114-3");
    assert.equal(m.method, "exact_date_surname_given");
  });
  it("leaves a tie it can't break unlinked and lists the candidates", () => {
    const m = matchPetition(p({ given: "John", surname: "Hart", trial_date: "1786-01-01" }), byDate, sessions);
    assert.equal(m.trial_id, null);
    assert.equal(m.method, "ambiguous");
    assert.match(m.note!, /t17860101-1.*t17860101-2/);
  });
  it("never links on a surname alone when the given name differs (a relative, co-defendant or victim)", () => {
    const wood = matchPetition(p({ given: "Thomas", surname: "Wood", trial_date: "1785-06-29" }), byDate, sessions);
    assert.deepEqual([wood.trial_id, wood.method], [null, "given_name_differs"]);
    assert.match(wood.note!, /t17850629-1 \(margaret wood\)/);
    const smith = matchPetition(p({ given: "Elizabeth", surname: "Smith" }), byDate, sessions);
    assert.deepEqual([smith.trial_id, smith.method], [null, "given_name_differs"]);
  });
  it("gives a surname-only alias the person's own given name", () => {
    // Ann Randall alias Cox is not John Cox.
    const m = matchPetition(p({ given: "Ann", surname: "Randall", aliases: "Cox", trial_date: "1785-06-29" }), byDate, sessions);
    assert.deepEqual([m.trial_id, m.method], [null, "given_name_differs"]);
  });
  it("links through a full-name alias on the trial side", () => {
    assert.equal(matchPetition(p({ given: "Joseph", surname: "France", trial_date: "1785-06-29" }), byDate, sessions).trial_id, "t17850629-2");
  });
  it("accepts spelling variants of one given name", () => {
    assert.equal(matchPetition(p({ given: "Luigo", surname: "Bonnevento", trial_date: "1785-06-29" }), byDate, sessions).trial_id, "t17850629-4");
    for (const [a, b] of [["ann", "anne"], ["kezia", "keziah"], ["winifred", "winnifred"], ["fredrick", "frederic"], ["eleanor", "eleaner"]]) {
      assert.ok(sameGiven(a, b), `${a} ~ ${b}`);
    }
    for (const [a, b] of [["john", "joan"], ["mary", "mark"], ["john", "adam"], ["thomas", "sarah"], ["jones", "james"], ["mary", "margaret"], ["daniel", "joseph"]]) {
      assert.ok(!sameGiven(a, b), `${a} !~ ${b}`);
    }
  });
  it("matches a petition alias or a trial alias, and Mc against Mac", () => {
    assert.equal(matchPetition(p({ given: "William", surname: "Ransmore" }), byDate, sessions).trial_id, "t17840114-4");
    assert.equal(matchPetition(p({ given: "Peter", surname: "McCarthy" }), byDate, sessions).trial_id, "t17840114-5");
    assert.equal(matchPetition(p({ given: "Bill", surname: "Brown", aliases: "William Moore" }), byDate, sessions).trial_id, "t17840114-4");
  });
  it("falls back to the session that opened before the date, labelled as such", () => {
    const m = matchPetition(p({ given: "Ann", surname: "Jones", trial_date: "1784-02-27" }), byDate, sessions);
    assert.deepEqual([m.trial_id, m.method], ["t17840225-1", "session_date_surname"]);
  });
  it("never links an unnamed (acquitted) defendant, or a petition without a date", () => {
    assert.equal(matchPetition(p({ surname: "Nobody" }), byDate, sessions).method, "unmatched");
    assert.equal(matchPetition(p({ trial_date: "" }), byDate, sessions).method, "no_trial_date");
  });
});
