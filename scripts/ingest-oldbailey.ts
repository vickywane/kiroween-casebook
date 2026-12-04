/**
 * Old Bailey ETL: XML dump → data/sherlock.db table historical_cases.
 *
 *   yarn ingest:oldbailey                    # parse, place on the map, write
 *   yarn ingest:oldbailey --max-queries 300  # fewer Nominatim lookups
 *   yarn ingest:oldbailey --offline          # use the cached lookups only, no network
 *
 * Input:  data/raw/oldbailey/sessionsPapers/*.xml  (OBO_XML_7-2.zip, figshare 4775434)
 * Cache:  scripts/oldbailey/geocode-cache.json     (Nominatim answers, committed)
 * Output: historical_cases rows (one per placed charge), historical_trials rows
 *         (full proceedings of every trial), plus data/reports/oldbailey-<time>.json
 *
 * Licence: CC BY-NC 4.0. The app credits the source and is non-commercial.
 */
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { openDb } from "./lib/db";
import { getTransformVersion } from "./lib/provenance";
import { ATTRIBUTION, LICENCE, parseSession, subLabel, type ParsedCharge, type ParsedTrial } from "./oldbailey/parse";
import {
  buildGazetteer,
  candidates,
  geocodeLocal,
  geocodeRemote,
  loadCache,
  nominatimQuery,
  saveCache,
  type Place,
} from "./oldbailey/geocode";
import { placeFromIndictment } from "./oldbailey/text-place";
import { groupOfHistoric } from "../src/lib/offence-groups";

const { values: args } = parseArgs({
  options: {
    dir: { type: "string", default: "data/raw/oldbailey/sessionsPapers" },
    db: { type: "string", default: "data/sherlock.db" },
    cache: { type: "string", default: "scripts/oldbailey/geocode-cache.json" },
    "max-queries": { type: "string", default: "900" },
    offline: { type: "boolean", default: false },
  },
});

const started = new Date().toISOString();
const transformVersion = getTransformVersion();
const files = readdirSync(args.dir!).filter((f) => f.endsWith(".xml")).sort();
if (files.length === 0) {
  console.error(`✗ no XML in ${args.dir}. Download OBO_XML_7-2.zip (figshare 4775434) and unzip it into data/raw/oldbailey/`);
  process.exit(1);
}

// 1. Parse
const charges: (ParsedCharge & { file: string })[] = [];
const trials: (ParsedTrial & { file: string })[] = [];
const skipped: Record<string, number> = {};
for (const f of files) {
  const r = parseSession(readFileSync(join(args.dir!, f), "utf8"));
  for (const c of r.charges) charges.push({ ...c, file: f });
  for (const t of r.trials) trials.push({ ...t, file: f });
  for (const [k, v] of Object.entries(r.skipped)) skipped[k] = (skipped[k] ?? 0) + v;
}
const caseNameOf = new Map(trials.map((t) => [t.trial_id, t.case_name]));
console.log(`parsed ${charges.length} charges and ${trials.length} trials from ${files.length} sessions`);

// 2. Place names → coordinates
const db = openDb(args.db!);
// Street names from police.uk crimes inside City of London neighbourhoods
// only. The local tier (and its CITY_WORDS guard) was built for the City:
// since police.uk now covers the whole Met, a London-wide street list would
// average every "Church Street" in London into one wrong point.
const cityNbhds = JSON.parse(readFileSync("data/raw/policeuk/neighbourhoods/city-of-london.json", "utf8")) as { id: string }[];
const gaz = buildGazetteer(
  db
    .prepare(
      "SELECT location_name, lat, lon FROM recent_area_counts WHERE level = 'street' AND neighbourhood IN (SELECT value FROM json_each(?))",
    )
    .all(JSON.stringify(cityNbhds.map((n) => n.id))) as { location_name: string | null; lat: number; lon: number }[],
);
console.log(`police.uk gazetteer: ${gaz.size} streets`);

// After about 1834 the XML marks no crime locations. For those charges, take
// a street or parish named in the indictment wording (never the testimony).
const textPlaced = new Map<string, "street" | "parish">();
for (const c of charges) {
  if (c.place_raw) continue;
  const tp = placeFromIndictment(c.offence_text);
  if (!tp) continue;
  c.place_raw = tp.phrase;
  textPlaced.set(c.id, tp.kind);
}
console.log(`place phrases from indictment wording: ${textPlaced.size} charges`);

const freq = new Map<string, number>();
for (const c of charges) if (c.place_raw) freq.set(c.place_raw, (freq.get(c.place_raw) ?? 0) + 1);

const placed = new Map<string, Place>();
const needRemote: string[] = [];
for (const raw of freq.keys()) {
  const local = geocodeLocal(candidates(raw), gaz);
  if (local) placed.set(raw, local);
  else needRemote.push(raw);
}
console.log(`placed from police.uk streets: ${placed.size} of ${freq.size} names`);

const cache = loadCache(args.cache!);
needRemote.sort((a, b) => (freq.get(b)! - freq.get(a)!));
let queries = 0;
// "all" runs until every name has been tried; the cache makes any run resumable.
const maxQueries = args["max-queries"] === "all" ? Infinity : Number(args["max-queries"]);
async function lookups() {
  for (const raw of needRemote) {
    const cands = candidates(raw);
    if (cands.length === 0) continue;
    const q = nominatimQuery(cands);
    if (!(q in cache)) {
      if (args.offline || queries >= maxQueries) continue;
      queries++;
      if (queries % 25 === 0) {
        saveCache(args.cache!, cache);
        console.log(`  …${queries} lookups`);
      }
    }
    const p = await geocodeRemote(cands, cache);
    if (p) placed.set(raw, p);
  }
  saveCache(args.cache!, cache);
}

async function main() {
await lookups();
console.log(`placed in total: ${placed.size} names (${queries} new Nominatim lookups)`);

// 3. Write
const SOURCE = "https://www.oldbaileyonline.org/record/";
const retrievedAt = statSync(join(args.dir!, files[0])).mtime.toISOString();

const insert = db.prepare(`INSERT INTO historical_cases (
  id, trial_id, year, date, offence_category, offence_group, offence_sub, offence_text, case_name, crime_date,
  verdict, verdict_category, verdict_subcategory, verdict_text,
  punishment, punishment_category, punishment_subcategory,
  defendant_name, defendant_gender, defendant_age, defendant_occupation, victim_name,
  location_raw, location_label, street_key, lat, lon,
  geocode_confidence, geocode_source, summary, is_violent, source_url, licence,
  attribution_text, retrieved_at, upstream_version, transform_version
) VALUES (
  @id, @trial_id, @year, @date, @offence_category, @offence_group, @offence_sub, @offence_text, @case_name, @crime_date,
  @verdict, @verdict_category, @verdict_subcategory, @verdict_text,
  @punishment, @punishment_category, @punishment_subcategory,
  @defendant_name, @defendant_gender, @defendant_age, @defendant_occupation, @victim_name,
  @location_raw, @location_label, @street_key, @lat, @lon,
  @geocode_confidence, @geocode_source, @summary, @is_violent, @source_url, @licence,
  @attribution_text, @retrieved_at, @upstream_version, @transform_version
)`);

const insertTrial = db.prepare(`INSERT INTO historical_trials (
  trial_id, date, year, case_name, transcript_json, people_json, places_json, word_count,
  source_url, licence, attribution_text, retrieved_at, upstream_version, transform_version
) VALUES (
  @trial_id, @date, @year, @case_name, @transcript_json, @people_json, @places_json, @word_count,
  @source_url, @licence, @attribution_text, @retrieved_at, @upstream_version, @transform_version
)`);

const byCategory: Record<string, number> = {};
let written = 0;
let rejected = 0;
let trialsWritten = 0;
db.transaction(() => {
  db.exec("DELETE FROM historical_cases");
  db.exec("DELETE FROM historical_trials");
  // Every trial's full proceedings, whether or not it can be placed on the map.
  const seenTrials = new Set<string>();
  for (const t of trials) {
    if (seenTrials.has(t.trial_id) || t.paragraphs.length === 0) {
      skipped[t.paragraphs.length === 0 ? "trial with no text" : "duplicate trial id"] =
        (skipped[t.paragraphs.length === 0 ? "trial with no text" : "duplicate trial id"] ?? 0) + 1;
      continue;
    }
    seenTrials.add(t.trial_id);
    try {
      insertTrial.run({
        trial_id: t.trial_id,
        date: t.date,
        year: t.year,
        case_name: t.case_name,
        transcript_json: JSON.stringify(t.paragraphs),
        people_json: JSON.stringify(t.people),
        places_json: JSON.stringify(t.places),
        word_count: t.word_count,
        source_url: `${SOURCE}${t.trial_id}`,
        licence: LICENCE,
        attribution_text: ATTRIBUTION,
        retrieved_at: retrievedAt,
        upstream_version: `OBO_XML_7-2:${t.file}`,
        transform_version: transformVersion,
      });
      trialsWritten++;
    } catch (e) {
      skipped["trial rejected by database rule"] = (skipped["trial rejected by database rule"] ?? 0) + 1;
      console.error("  trial rejected:", t.trial_id, (e as Error).message);
    }
  }

  for (const c of charges) {
    const p = c.place_raw ? placed.get(c.place_raw) : undefined;
    if (!p || !c.place_raw) continue;
    const text = c.offence_text.replace(/^that\s+/i, "");
    try {
      insert.run({
        id: c.id,
        trial_id: c.trial_id,
        year: c.year,
        date: c.date,
        offence_category: c.offence_category,
        offence_group: groupOfHistoric(c.offence_category),
        offence_sub: subLabel(c.offence_sub),
        offence_text: c.offence_text,
        case_name: caseNameOf.get(c.trial_id) ?? c.trial_id,
        crime_date: c.crime_date,
        verdict: c.verdict,
        verdict_category: c.verdict_category,
        verdict_subcategory: c.verdict_subcategory,
        verdict_text: c.verdict_text,
        punishment: c.punishment,
        punishment_category: c.punishment_category,
        punishment_subcategory: c.punishment_subcategory,
        defendant_name: c.defendant_name,
        defendant_gender: c.defendant_gender,
        defendant_age: c.defendant_age,
        defendant_occupation: c.defendant_occupation,
        victim_name: c.victim_name,
        location_raw: c.place_raw,
        location_label: p.label,
        street_key: p.key,
        lat: p.lat,
        lon: p.lon,
        // A phrase from the indictment names a street or parish, never a door:
        // a parish is an area, a street is at best a street.
        geocode_confidence: textPlaced.get(c.id) === "parish" ? "area" : textPlaced.has(c.id) && p.confidence === "exact" ? "street" : p.confidence,
        geocode_source: textPlaced.has(c.id) ? "text" : p.source,
        summary: `Indicted for ${text.charAt(0).toLowerCase()}${text.slice(1)}`,
        is_violent: c.is_violent ? 1 : 0,
        source_url: `${SOURCE}${c.trial_id}`,
        licence: LICENCE,
        attribution_text: ATTRIBUTION,
        retrieved_at: retrievedAt,
        upstream_version: `OBO_XML_7-2:${c.file}`,
        transform_version: transformVersion,
      });
      written++;
      byCategory[c.offence_category] = (byCategory[c.offence_category] ?? 0) + 1;
    } catch (e) {
      rejected++;
      skipped["row rejected by database rule"] = (skipped["row rejected by database rule"] ?? 0) + 1;
      if (rejected <= 3) console.error("  rejected:", c.id, (e as Error).message);
    }
  }
})();

const unplaced = charges.filter((c) => !c.place_raw).length;
const decades: Record<string, { charges: number; named_place: number; on_map: number; from_text: number }> = {};
for (const c of charges) {
  const d = `${Math.floor(c.year / 10) * 10}s`;
  const e = (decades[d] ??= { charges: 0, named_place: 0, on_map: 0, from_text: 0 });
  e.charges++;
  if (c.place_raw) e.named_place++;
}
for (const r of db.prepare("SELECT (year / 10) * 10 AS d, COUNT(*) n, SUM(geocode_source = 'text') t FROM historical_cases GROUP BY 1").all() as { d: number; n: number; t: number }[]) {
  const e = decades[`${r.d}s`];
  if (e) { e.on_map = r.n; e.from_text = r.t; }
}
const report = {
  started,
  finished: new Date().toISOString(),
  transform_version: transformVersion,
  sessions: files.length,
  charges_parsed: charges.length,
  charges_without_place_in_text: unplaced,
  charges_placed_and_written: written,
  trials_parsed: trials.length,
  trials_written: trialsWritten,
  trial_words: trials.reduce((s, t) => s + t.word_count, 0),
  charges_with_place_from_indictment: textPlaced.size,
  coverage_by_decade: decades,
  place_names: freq.size,
  place_names_placed: placed.size,
  by_confidence: db.prepare("SELECT geocode_confidence AS k, COUNT(*) AS n FROM historical_cases GROUP BY 1").all(),
  by_source: db.prepare("SELECT geocode_source AS k, COUNT(*) AS n FROM historical_cases GROUP BY 1").all(),
  by_category: byCategory,
  skipped,
};
db.prepare("INSERT INTO ingest_runs (source, started_at, finished_at, transform_version, stats_json) VALUES (?, ?, ?, ?, ?)").run(
  "oldbailey",
  started,
  report.finished,
  transformVersion,
  JSON.stringify(report),
);
db.close();
mkdirSync("data/reports", { recursive: true });
const out = `data/reports/oldbailey-${started.replace(/[:.]/g, "-")}.json`;
writeFileSync(out, JSON.stringify(report, null, 2));
console.log(`✓ wrote ${written} cases and ${trialsWritten} full trials (report: ${out})`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
