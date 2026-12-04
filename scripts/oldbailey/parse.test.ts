import assert from "node:assert/strict";
import { test } from "node:test";
import { parseSession, plain } from "./parse";

const trial = (verdictCat: string, verdictText: string, extra = "") => `
<div1 type="trialAccount" id="t17800628-1">
  <interp inst="t17800628-1" type="date" value="17800628"/>
  <join result="criminalCharge" id="c1" targOrder="Y" targets="t17800628-1-defend1 t17800628-1-off1 t17800628-1-verdict1"/>
  <p>1. <persName id="t17800628-1-defend1" type="defendantName">JOHN <interp inst="t17800628-1-defend1" type="surname" value="SMITH"/><interp inst="t17800628-1-defend1" type="given" value="JOHN"/></persName>
  was indicted for <rs id="t17800628-1-off1" type="offenceDescription"><interp inst="t17800628-1-off1" type="offenceCategory" value="theft"/><interp inst="t17800628-1-off1" type="offenceSubcategory" value="highwayRobbery"/>
  robbing <rs id="o" type="occupation">Sir</rs> Jane Doe on the highway</rs>.</p>
  <p>I was in <placeName id="t17800628-1-crimeloc1">Fleet-street</placeName><interp inst="t17800628-1-crimeloc1" type="placeName" value="Fleet-street"/><interp inst="t17800628-1-crimeloc1" type="type" value="crimeLocation"/>
  <join result="offencePlace" targOrder="Y" targets="t17800628-1-off1 t17800628-1-crimeloc1"/> when he took my watch.</p>
  <p><rs id="t17800628-1-verdict1" type="verdictDescription"><interp inst="t17800628-1-verdict1" type="verdictCategory" value="${verdictCat}"/>${verdictText}</rs>.</p>
  ${extra}
</div1>`;

test("plain strips tags and entities", () => {
  assert.equal(plain("<p>Tom &amp;  Jerry <b>ran</b> .</p>"), "Tom & Jerry ran.");
});

test("a guilty verdict keeps the defendant name, with place and offence mapped", () => {
  const { charges } = parseSession(trial("guilty", "GUILTY"));
  assert.equal(charges.length, 1);
  const c = charges[0];
  assert.equal(c.verdict, "Guilty");
  assert.equal(c.defendant_name, "John Smith");
  assert.equal(c.offence_category, "Robbery");
  assert.equal(c.place_raw, "Fleet-street");
  assert.equal(c.date, "1780-06-28");
  assert.ok(c.offence_text.includes("robbing Sir Jane Doe on the highway"));
});

test("a not-guilty person never appears as a perpetrator", () => {
  const { charges } = parseSession(trial("notGuilty", "NOT GUILTY"));
  assert.equal(charges[0].verdict, "Not guilty");
  assert.equal(charges[0].defendant_name, null);
});

test("a charge without a verdict is skipped, never published", () => {
  const xml = trial("guilty", "GUILTY").replace("t17800628-1-verdict1\"/>", "t17800628-1-missing\"/>");
  const { charges, skipped } = parseSession(xml);
  assert.equal(charges.length, 0);
  assert.equal(skipped["charge without offence or verdict"], 1);
});

test("sexual offences are kept", () => {
  const xml = trial("guilty", "GUILTY").replace('value="theft"', 'value="sexual"');
  const { charges } = parseSession(xml);
  assert.equal(charges.length, 1);
});

test("the full proceedings are kept, nothing shortened", () => {
  const long = "The witness said a great deal. ".repeat(400).trim();
  const { trials, charges } = parseSession(trial("guilty", "GUILTY", `<p>${long}</p>`));
  assert.equal(trials.length, 1);
  const t = trials[0];
  assert.equal(t.trial_id, "t17800628-1");
  assert.equal(t.paragraphs.length, 4);
  assert.equal(t.paragraphs[3], long);
  assert.ok(!t.paragraphs.some((p) => p.endsWith("…")));
  assert.ok(t.word_count > 2400);
  // the charge keeps the whole verdict and offence wording
  assert.equal(charges[0].verdict_text, "GUILTY");
  assert.ok(charges[0].offence_text.includes("robbing Sir Jane Doe on the highway"));
});

test("a trial has a case name, people and places", () => {
  const { trials } = parseSession(trial("guilty", "GUILTY"));
  const t = trials[0];
  assert.equal(t.case_name, "John Smith: highway robbery, 28 June 1780");
  assert.deepEqual(t.people.map((p) => [p.role, p.name]), [["defendant", "John Smith"]]);
  assert.deepEqual(t.places, [{ name: "Fleet-street", type: "crimeLocation" }]);
});

test("an acquitted defendant is not named in the case name or people list", () => {
  const { trials } = parseSession(trial("notGuilty", "NOT GUILTY"));
  const t = trials[0];
  assert.equal(t.case_name, "Highway robbery, 28 June 1780");
  assert.equal(t.people[0].role, "defendant");
  assert.equal(t.people[0].name, null);
});

test("a trial without charge markup still keeps its proceedings", () => {
  const xml = trial("guilty", "GUILTY").replace(/<join result="criminalCharge"[^>]*\/>/, "");
  const { charges, trials, skipped } = parseSession(xml);
  assert.equal(charges.length, 0);
  assert.equal(trials.length, 1);
  assert.equal(skipped["no criminalCharge join"], 1);
});

test("later defendant ids (def1-148-18800112) are still linked to their charge", () => {
  const xml = trial("guilty", "GUILTY").replaceAll("t17800628-1-defend1", "def1-1-17800628");
  const { charges, trials } = parseSession(xml);
  assert.equal(charges[0].defendant_name, "John Smith");
  assert.equal(trials[0].case_name, "John Smith: highway robbery, 28 June 1780");
});
