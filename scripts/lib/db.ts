import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { namesBeforeYear } from "../../src/lib/hundred-year-rule";

export type DB = Database.Database;

/**
 * Schema for the published database. Data rules from
 * .kiro/steering/tone-and-data-rules.md are repeated here as constraints, so a
 * row that breaks them cannot be written even if the transform has a bug.
 */
/** Bump when a table definition changes; generated tables are rebuilt on mismatch. */
const SCHEMA_VERSION = 5;

/** From src/lib/hundred-year-rule.ts, fixed into the CHECKs when the tables are created. */
const CUTOFF = namesBeforeYear();

const SCHEMA = `
CREATE TABLE IF NOT EXISTS recent_area_counts (
  id                TEXT PRIMARY KEY,
  level             TEXT NOT NULL CHECK (level IN ('street', 'neighbourhood')),
  category          TEXT NOT NULL,
  month             TEXT NOT NULL CHECK (month GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]'),
  lat               REAL NOT NULL CHECK (lat BETWEEN -90 AND 90),
  lon               REAL NOT NULL CHECK (lon BETWEEN -180 AND 180),
  location_name     TEXT,
  count             INTEGER NOT NULL CHECK (count >= 1),
  force             TEXT NOT NULL,
  neighbourhood     TEXT,
  source            TEXT NOT NULL,
  source_url        TEXT NOT NULL,
  source_query      TEXT NOT NULL,
  licence           TEXT NOT NULL,
  attribution_text  TEXT NOT NULL,
  retrieved_at      TEXT NOT NULL,
  upstream_version  TEXT NOT NULL,
  transform_version TEXT NOT NULL,
  -- Outcome groups (scripts/policeuk/outcomes.ts) of the crimes in this count,
  -- as of the release in outcome_as_of. Outcomes change from release to
  -- release, so they always travel with that date. Every crime is in exactly
  -- one group; anti-social behaviour has no outcome and is all "none".
  outcome_no_suspect          INTEGER NOT NULL CHECK (outcome_no_suspect >= 0),
  outcome_under_investigation INTEGER NOT NULL CHECK (outcome_under_investigation >= 0),
  outcome_unable_to_prosecute INTEGER NOT NULL CHECK (outcome_unable_to_prosecute >= 0),
  outcome_charged             INTEGER NOT NULL CHECK (outcome_charged >= 0),
  outcome_out_of_court        INTEGER NOT NULL CHECK (outcome_out_of_court >= 0),
  outcome_other_organisation  INTEGER NOT NULL CHECK (outcome_other_organisation >= 0),
  outcome_unavailable         INTEGER NOT NULL CHECK (outcome_unavailable >= 0),
  outcome_none                INTEGER NOT NULL CHECK (outcome_none >= 0),
  outcome_as_of     TEXT NOT NULL CHECK (outcome_as_of GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]'),
  CHECK (outcome_no_suspect + outcome_under_investigation + outcome_unable_to_prosecute + outcome_charged
         + outcome_out_of_court + outcome_other_organisation + outcome_unavailable + outcome_none = count),
  CHECK (category <> 'anti-social-behaviour' OR outcome_none = count)
);
CREATE INDEX IF NOT EXISTS idx_rac_month_category ON recent_area_counts (month, category);
CREATE INDEX IF NOT EXISTS idx_rac_lat_lon ON recent_area_counts (lat, lon);
CREATE INDEX IF NOT EXISTS idx_rac_force_month ON recent_area_counts (force, month);

-- Old Bailey charges that could be placed on the map. Rebuilt by
-- scripts/ingest-oldbailey.ts. The CHECKs repeat the steering rules: a bad
-- row cannot be written even if the transform has a bug.
CREATE TABLE IF NOT EXISTS historical_cases (
  id                 TEXT PRIMARY KEY,
  trial_id           TEXT NOT NULL,
  year               INTEGER NOT NULL,
  date               TEXT NOT NULL,
  offence_category   TEXT NOT NULL,
  offence_group      TEXT NOT NULL,
  offence_sub        TEXT NOT NULL,
  offence_text       TEXT NOT NULL,
  case_name          TEXT NOT NULL,
  crime_date         TEXT,
  verdict            TEXT NOT NULL CHECK (length(verdict) > 0),
  verdict_category   TEXT NOT NULL,
  verdict_subcategory TEXT,
  verdict_text       TEXT NOT NULL,
  punishment         TEXT,
  punishment_category TEXT,
  punishment_subcategory TEXT,
  defendant_name     TEXT,
  defendant_gender   TEXT,
  defendant_age      TEXT,
  defendant_occupation TEXT,
  victim_name        TEXT,
  location_raw       TEXT NOT NULL,
  location_label     TEXT NOT NULL,
  street_key         TEXT NOT NULL,
  lat                REAL NOT NULL CHECK (lat BETWEEN 51 AND 52),
  lon                REAL NOT NULL CHECK (lon BETWEEN -1 AND 1),
  geocode_confidence TEXT NOT NULL CHECK (geocode_confidence IN ('exact', 'street', 'area')),
  geocode_source     TEXT NOT NULL,
  summary            TEXT NOT NULL,
  is_violent         INTEGER NOT NULL,
  source_url         TEXT NOT NULL CHECK (length(source_url) > 0),
  licence            TEXT NOT NULL,
  attribution_text   TEXT NOT NULL,
  retrieved_at       TEXT NOT NULL,
  upstream_version   TEXT NOT NULL,
  transform_version  TEXT NOT NULL,
  -- An acquitted person never appears as a perpetrator.
  CHECK (verdict_category = 'guilty' OR defendant_name IS NULL),
  -- Names only for cases more than 100 years old (Old Bailey ends in 1913).
  CHECK (year < ${CUTOFF} OR (defendant_name IS NULL AND victim_name IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_hc_lat_lon ON historical_cases (lat, lon);
CREATE INDEX IF NOT EXISTS idx_hc_street ON historical_cases (street_key);
CREATE INDEX IF NOT EXISTS idx_hc_trial ON historical_cases (trial_id);

-- The full proceedings of every Old Bailey trial, placed on the map or not.
-- One row per trial (charges share it), nothing shortened. Rebuilt by
-- scripts/ingest-oldbailey.ts.
CREATE TABLE IF NOT EXISTS historical_trials (
  trial_id           TEXT PRIMARY KEY,
  date               TEXT NOT NULL,
  year               INTEGER NOT NULL,
  case_name          TEXT NOT NULL CHECK (length(case_name) > 0),
  -- JSON array of paragraph strings, in order.
  transcript_json    TEXT NOT NULL CHECK (json_valid(transcript_json) AND json_array_length(transcript_json) > 0),
  -- JSON array of {id, role, name, gender, age, occupation, aliases}.
  people_json        TEXT NOT NULL CHECK (json_valid(people_json)),
  -- JSON array of {name, type}.
  places_json        TEXT NOT NULL CHECK (json_valid(places_json)),
  word_count         INTEGER NOT NULL,
  source_url         TEXT NOT NULL CHECK (length(source_url) > 0),
  licence            TEXT NOT NULL,
  attribution_text   TEXT NOT NULL,
  retrieved_at       TEXT NOT NULL,
  upstream_version   TEXT NOT NULL,
  transform_version  TEXT NOT NULL,
  -- Transcripts name everyone in court, so only cases more than 100 years old.
  CHECK (year < ${CUTOFF})
);

-- London Datastore files used for recent_lsoa_counts, with their provenance.
-- Rows point here instead of repeating the same text on millions of rows;
-- the recent_lsoa_counts_full view gives every row its provenance columns.
CREATE TABLE IF NOT EXISTS datastore_resources (
  resource_id         TEXT PRIMARY KEY,
  resource_title      TEXT NOT NULL,
  resource_updated_at TEXT NOT NULL,
  source              TEXT NOT NULL CHECK (source = 'datastore'),
  source_url          TEXT NOT NULL CHECK (length(source_url) > 0),
  source_query        TEXT NOT NULL,
  licence             TEXT NOT NULL CHECK (length(licence) > 0),
  attribution_text    TEXT NOT NULL CHECK (length(attribution_text) > 0),
  retrieved_at        TEXT NOT NULL,
  upstream_version    TEXT NOT NULL,
  transform_version   TEXT NOT NULL
);

-- MPS recorded crime by LSOA 2021 and month (Met only, no City of London).
-- Non-zero cells only: a missing cell inside a covered month means 0.
-- Aggregate counts: no individual crimes, no names.
CREATE TABLE IF NOT EXISTS recent_lsoa_counts (
  lsoa_code                 TEXT NOT NULL CHECK (lsoa_code GLOB 'E01[0-9][0-9][0-9][0-9][0-9][0-9]'),
  month                     TEXT NOT NULL CHECK (month GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]'),
  major_category            TEXT NOT NULL,
  minor_category            TEXT NOT NULL,
  minor_category_normalised TEXT NOT NULL,
  -- Set when the normalised name joins wordings that changed over time.
  series_break              TEXT,
  count                     INTEGER NOT NULL CHECK (count >= 1),
  resource_id               TEXT NOT NULL REFERENCES datastore_resources (resource_id),
  PRIMARY KEY (lsoa_code, month, minor_category)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_rlc_month_major ON recent_lsoa_counts (month, major_category);
CREATE VIEW IF NOT EXISTS recent_lsoa_counts_full AS
  SELECT c.*, r.resource_title, r.resource_updated_at, r.source, r.source_url, r.source_query, r.licence,
         r.attribution_text, r.retrieved_at, r.upstream_version, r.transform_version
  FROM recent_lsoa_counts c JOIN datastore_resources r USING (resource_id);

-- Area context per London LSOA 2021: IMD 2025 rank and decile (1 = most
-- deprived 10%) and population. Plain context for the recent layer only:
-- never combined with crime into a score. The IoD Crime domain is not stored.
CREATE TABLE IF NOT EXISTS lsoa_context (
  lsoa_code          TEXT PRIMARY KEY CHECK (lsoa_code GLOB 'E01[0-9][0-9][0-9][0-9][0-9][0-9]'),
  lsoa_name          TEXT NOT NULL,
  lad_code           TEXT NOT NULL,
  lad_name           TEXT NOT NULL,
  imd_rank           INTEGER NOT NULL CHECK (imd_rank >= 1),
  imd_decile         INTEGER NOT NULL CHECK (imd_decile BETWEEN 1 AND 10),
  population_mid2022 INTEGER NOT NULL CHECK (population_mid2022 >= 0),
  source             TEXT NOT NULL,
  source_url         TEXT NOT NULL CHECK (length(source_url) > 0),
  licence            TEXT NOT NULL CHECK (length(licence) > 0),
  attribution_text   TEXT NOT NULL CHECK (length(attribution_text) > 0),
  retrieved_at       TEXT NOT NULL,
  upstream_version   TEXT NOT NULL,
  transform_version  TEXT NOT NULL
);

-- Static boundary files written to public/data by scripts/ingest-context.ts.
CREATE TABLE IF NOT EXISTS boundary_files (
  name               TEXT PRIMARY KEY,
  path               TEXT NOT NULL,
  features           INTEGER NOT NULL CHECK (features > 0),
  bytes              INTEGER NOT NULL,
  gzip_bytes         INTEGER NOT NULL,
  sha256             TEXT NOT NULL,
  source             TEXT NOT NULL,
  source_url         TEXT NOT NULL CHECK (length(source_url) > 0),
  licence            TEXT NOT NULL CHECK (length(licence) > 0),
  attribution_text   TEXT NOT NULL CHECK (length(attribution_text) > 0),
  retrieved_at       TEXT NOT NULL,
  upstream_version   TEXT NOT NULL,
  transform_version  TEXT NOT NULL
);

-- Digital Panopticon Judges' Reports (1784-1827), every column in full, linked
-- to an Old Bailey trial where the match is certain. Rebuilt by
-- scripts/ingest-petitions.ts.
CREATE TABLE IF NOT EXISTS historical_petitions (
  dp_id                TEXT NOT NULL PRIMARY KEY,
  given                TEXT NOT NULL,
  surname              TEXT NOT NULL,
  aliases              TEXT NOT NULL,
  age                  TEXT NOT NULL,
  court                TEXT NOT NULL,
  trial_date           TEXT NOT NULL,
  crime                TEXT NOT NULL,
  initial_sentence     TEXT NOT NULL,
  sentence_type        TEXT NOT NULL,
  sentence_commuted    TEXT NOT NULL,
  grounds_clemency     TEXT NOT NULL,
  recommendation       TEXT NOT NULL,
  recommendation_type  TEXT NOT NULL,
  additional_info      TEXT NOT NULL,
  doc_description      TEXT NOT NULL,
  doc_date             TEXT NOT NULL,
  doc_type             TEXT NOT NULL,
  tna_reference        TEXT NOT NULL,
  tna_discovery_id     TEXT NOT NULL,
  trial_id             TEXT,
  match_method         TEXT NOT NULL,
  match_note           TEXT,
  source               TEXT NOT NULL,
  source_url           TEXT NOT NULL CHECK (source_url GLOB 'https://discovery.nationalarchives.gov.uk/details/r/C*'),
  licence              TEXT NOT NULL CHECK (length(licence) > 0),
  attribution_text     TEXT NOT NULL CHECK (length(attribution_text) > 0),
  retrieved_at         TEXT NOT NULL,
  upstream_version     TEXT NOT NULL,
  transform_version    TEXT NOT NULL,
  CHECK (trial_id IS NULL OR match_method NOT IN ('ambiguous', 'unmatched', 'no_trial_date', 'given_name_differs'))
);
CREATE INDEX IF NOT EXISTS idx_hp_trial ON historical_petitions (trial_id);

CREATE TABLE IF NOT EXISTS ingest_runs (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  source            TEXT NOT NULL,
  started_at        TEXT NOT NULL,
  finished_at       TEXT,
  transform_version TEXT NOT NULL,
  stats_json        TEXT
);
`;

export function openDb(path: string): DB {
  mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path);
  // Keep the published artefact a single self-contained file.
  db.pragma("journal_mode = DELETE");
  db.pragma("foreign_keys = ON");
  // Generated tables are rebuilt from data/raw, so an old layout is dropped
  // rather than migrated. Re-run both ingests (with --offline) to refill them.
  if (db.pragma("user_version", { simple: true }) !== SCHEMA_VERSION) {
    db.exec("DROP TABLE IF EXISTS recent_area_counts");
    db.exec("DROP TABLE IF EXISTS historical_cases");
    db.exec("DROP TABLE IF EXISTS historical_trials");
    db.exec("DROP VIEW IF EXISTS recent_lsoa_counts_full");
    db.exec("DROP TABLE IF EXISTS recent_lsoa_counts");
    db.exec("DROP TABLE IF EXISTS datastore_resources");
    db.exec("DROP TABLE IF EXISTS lsoa_context");
    db.exec("DROP TABLE IF EXISTS boundary_files");
    db.exec("DROP TABLE IF EXISTS historical_petitions");
    db.pragma(`user_version = ${SCHEMA_VERSION}`);
  }
  db.exec(SCHEMA);
  return db;
}
