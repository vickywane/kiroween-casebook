/**
 * Load the published SQLite build into a fresh DynamoDB table.
 *
 *   yarn load:dynamo --dry-run                 # build + validate items, no AWS calls
 *   yarn load:dynamo --create                  # create casebook-<version>, then load
 *   yarn load:dynamo --table casebook-abc123   # load into an existing table
 *
 * One table per build: load a new table, check it, then point the app at it
 * with CASEBOOK_TABLE. Users never read a half-loaded table, and rolling back
 * is switching the variable back.
 *
 * Items are streamed from SQLite: the build is millions of rows, so nothing
 * holds every item at once. A first pass validates every item (keys unique,
 * each under the 400 KB item limit) and counts them; --dry-run stops there.
 *
 * Key layout (single table):
 *   street count         PK CELL#<geohash6>            SK CRIME#<month>#<category>#<id>   (+ outcome_* counts, outcome_as_of)
 *   neighbourhood total  PK NBHD#<force>#<code>         SK <month>#<category>              (+ outcome_* counts, outcome_as_of)
 *   Old Bailey charge    PK CELL#<geohash6>            SK CASE#<year>#<charge id>
 *   Old Bailey trial     PK TRIAL#<trial id>           SK META            (case name, people, places, judges' reports)
 *   trial transcript     PK TRIAL#<trial id>           SK PART#<0000>     (full text in order, split to fit 400 KB items)
 *   Compare figures      PK STREET#<street key>        SK COMPARE#STREET | COMPARE#MILE
 *   LSOA context         PK LSOA#<lsoa21 code>         SK CONTEXT         (IMD 2025 rank, decile, population)
 *   LSOA crime trend     PK LSOA#<lsoa21 code>         SK TREND#MAJOR     (Datastore monthly counts by major category)
 *   build info           PK META                        SK BUILD
 */
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { parseArgs } from "node:util";
import Database from "better-sqlite3";
import {
  CreateTableCommand,
  DescribeTableCommand,
  DynamoDBClient,
  ResourceNotFoundException,
  waitUntilTableExists,
} from "@aws-sdk/client-dynamodb";
import { BatchWriteCommand, DynamoDBDocumentClient, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { encodeGeohash } from "../src/lib/geohash";
import { namesBeforeYear } from "../src/lib/hundred-year-rule";
import { buildCompare, type CaseRow, type PoliceRow } from "./build-compare";
import { OUTCOME_GROUPS } from "./policeuk/outcomes";

const { values: args } = parseArgs({
  options: {
    db: { type: "string", default: "data/sherlock.db" },
    table: { type: "string" },
    region: { type: "string", default: process.env.AWS_REGION ?? "us-east-1" },
    create: { type: "boolean", default: false },
    "dry-run": { type: "boolean", default: false },
  },
});

type Item = Record<string, string | number>;

function fail(msg: string): never {
  console.error(`✗ ${msg}`);
  process.exit(1);
}

const MAX_ITEM_BYTES = 400 * 1024;
const NAMES_BEFORE_YEAR = namesBeforeYear();

const db = new Database(args.db!, { readonly: true, fileMustExist: true });
const hasTable = (name: string) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE name = ?").get(name);

// ── police.uk counts ─────────────────────────────────────────────────────────
interface Row {
  id: string; level: "street" | "neighbourhood"; category: string; month: string; lat: number; lon: number;
  location_name: string | null; count: number; force: string; neighbourhood: string | null; source: string;
  source_url: string; licence: string; attribution_text: string; transform_version: string; outcome_as_of: string;
  [k: `outcome_${string}`]: number | string;
}

function toItem(r: Row): Item {
  if (!Number.isInteger(r.count) || r.count < 1) fail(`${r.id}: invalid count ${r.count}`);
  if (!r.source_url || !r.licence) fail(`${r.id}: missing source or licence`);
  const base: Item = {
    level: r.level, category: r.category, month: r.month, lat: r.lat, lon: r.lon, force: r.force,
    source: r.source, source_url: r.source_url, licence: r.licence, count: r.count, outcome_as_of: r.outcome_as_of,
  };
  let sum = 0;
  for (const g of OUTCOME_GROUPS) {
    const n = Number(r[`outcome_${g}`]);
    sum += n;
    if (n) base[`outcome_${g}`] = n;
  }
  if (sum !== r.count) fail(`${r.id}: outcome groups add up to ${sum}, count is ${r.count}`);
  if (r.location_name) base.location_name = r.location_name;
  if (r.neighbourhood) base.neighbourhood = r.neighbourhood;
  if (r.level === "street") return { PK: `CELL#${encodeGeohash(r.lat, r.lon)}`, SK: `CRIME#${r.month}#${r.category}#${r.id}`, ...base };
  if (!r.neighbourhood) fail(`${r.id}: neighbourhood row has no neighbourhood code`);
  return { PK: `NBHD#${r.force}#${r.neighbourhood}`, SK: `${r.month}#${r.category}`, ...base };
}

const policeSql = `SELECT id, level, category, month, lat, lon, location_name, count, force, neighbourhood, source, source_url,
  licence, attribution_text, transform_version, outcome_as_of, ${OUTCOME_GROUPS.map((g) => `outcome_${g}`).join(", ")} FROM recent_area_counts`;

// ── Old Bailey ───────────────────────────────────────────────────────────────
interface CaseDbRow {
  id: string; trial_id: string; year: number; date: string; offence_category: string; offence_group: string;
  offence_sub: string; offence_text: string; case_name: string; crime_date: string | null; verdict: string;
  verdict_category: string; verdict_subcategory: string | null; verdict_text: string; punishment: string | null;
  punishment_category: string | null; punishment_subcategory: string | null; defendant_name: string | null;
  defendant_gender: string | null; defendant_age: string | null; defendant_occupation: string | null;
  victim_name: string | null; location_raw: string; location_label: string; street_key: string; lat: number;
  lon: number; geocode_confidence: string; geocode_source: string; summary: string; is_violent: number;
  source_url: string; licence: string; attribution_text: string;
}
interface TrialDbRow {
  trial_id: string; date: string; year: number; case_name: string; transcript_json: string; people_json: string;
  places_json: string; word_count: number; source_url: string; licence: string;
}

// Same rules as the "Validate case and trial records" Kiro hook. A violation stops the load.
function toCaseItem(c: CaseDbRow): Item {
  if (!c.verdict) fail(`${c.id}: verdict is empty`);
  if (!c.source_url) fail(`${c.id}: source_url is empty`);
  if (c.year >= NAMES_BEFORE_YEAR && (c.defendant_name || c.victim_name)) fail(`${c.id}: a name on a case under 100 years old`);
  if (c.verdict_category !== "guilty" && c.defendant_name) fail(`${c.id}: a defendant name without a guilty verdict`);
  const item: Item = {
    PK: `CELL#${encodeGeohash(c.lat, c.lon)}`,
    SK: `CASE#${String(c.year).padStart(4, "0")}#${c.id}`,
    id: c.id, trial_id: c.trial_id, year: c.year, date: c.date, offence_category: c.offence_category,
    offence_group: c.offence_group, offence_sub: c.offence_sub, offence_text: c.offence_text, case_name: c.case_name,
    verdict: c.verdict, verdict_category: c.verdict_category, verdict_text: c.verdict_text, location_raw: c.location_raw,
    location_label: c.location_label, street_key: c.street_key, lat: c.lat, lon: c.lon,
    geocode_confidence: c.geocode_confidence, geocode_source: c.geocode_source, summary: c.summary,
    is_violent: c.is_violent, source_url: c.source_url, licence: c.licence,
  };
  const optional = {
    crime_date: c.crime_date, verdict_subcategory: c.verdict_subcategory, punishment: c.punishment,
    punishment_category: c.punishment_category, punishment_subcategory: c.punishment_subcategory,
    defendant_name: c.defendant_name, defendant_gender: c.defendant_gender, defendant_age: c.defendant_age,
    defendant_occupation: c.defendant_occupation, victim_name: c.victim_name,
  };
  for (const [k, v] of Object.entries(optional)) if (v) item[k] = v;
  return item;
}

// DynamoDB items max out at 400 KB. 100,000 UTF-16 code units are at most
// 300 KB of UTF-8, leaving room for keys. Paragraphs never contain newlines
// (plain() collapses whitespace), so the client rejoins parts and splits on
// blank lines to get the exact paragraph list back.
const PART_CHARS = 100_000;
function splitText(text: string): string[] {
  const parts: string[] = [];
  for (let i = 0; i < text.length; ) {
    let end = Math.min(text.length, i + PART_CHARS);
    if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1])) end--;
    parts.push(text.slice(i, end));
    i = end;
  }
  return parts;
}

const PETITION_FIELDS = [
  "dp_id", "given", "surname", "aliases", "age", "court", "trial_date", "crime", "initial_sentence", "sentence_type",
  "sentence_commuted", "grounds_clemency", "recommendation", "recommendation_type", "additional_info", "doc_description",
  "doc_date", "doc_type", "tna_reference", "tna_discovery_id", "match_method", "source_url", "licence",
] as const;
const petitionsByTrial = new Map<string, Record<string, string>[]>();
if (hasTable("historical_petitions")) {
  for (const p of db.prepare(`SELECT trial_id, ${PETITION_FIELDS.join(", ")} FROM historical_petitions WHERE trial_id IS NOT NULL ORDER BY dp_id`).iterate() as Iterable<Record<string, string>>) {
    const { trial_id, ...rest } = p;
    const kept = Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== "" && v !== null));
    (petitionsByTrial.get(trial_id) ?? petitionsByTrial.set(trial_id, []).get(trial_id)!).push(kept);
  }
}

function* trialItems(t: TrialDbRow): Generator<Item> {
  if (t.year >= NAMES_BEFORE_YEAR) fail(`${t.trial_id}: a transcript of a case under 100 years old`);
  if (!t.source_url) fail(`${t.trial_id}: source_url is empty`);
  const paragraphs = JSON.parse(t.transcript_json) as string[];
  if (paragraphs.some((p) => p.includes("\n"))) fail(`${t.trial_id}: a paragraph contains a newline`);
  const parts = splitText(paragraphs.join("\n\n"));
  const meta: Item = {
    PK: `TRIAL#${t.trial_id}`, SK: "META", trial_id: t.trial_id, date: t.date, year: t.year, case_name: t.case_name,
    people: t.people_json, places: t.places_json, word_count: t.word_count, paragraphs: paragraphs.length,
    parts: parts.length, source_url: t.source_url, licence: t.licence,
  };
  const pets = petitionsByTrial.get(t.trial_id);
  if (pets) meta.petitions = JSON.stringify(pets);
  yield meta;
  for (const [n, text] of parts.entries()) yield { PK: `TRIAL#${t.trial_id}`, SK: `PART#${String(n).padStart(4, "0")}`, text };
}

// ── Context layers ───────────────────────────────────────────────────────────
function* lsoaItems(): Generator<Item> {
  if (hasTable("lsoa_context")) {
    for (const r of db.prepare("SELECT * FROM lsoa_context").iterate() as Iterable<Record<string, string | number>>) {
      yield {
        PK: `LSOA#${r.lsoa_code}`, SK: "CONTEXT", lsoa_name: r.lsoa_name, lad_code: r.lad_code, lad_name: r.lad_name,
        imd_rank: r.imd_rank, imd_decile: r.imd_decile, population_mid2022: r.population_mid2022,
        source_url: r.source_url, licence: r.licence,
      };
    }
  }
  if (hasTable("recent_lsoa_counts")) {
    // One item per LSOA: { month: { major: count } }, majors being the stable
    // trend level. Minor categories stay in SQLite (series breaks).
    let cur: string | null = null;
    let series: Record<string, Record<string, number>> = {};
    const flush = (): Item => ({ PK: `LSOA#${cur}`, SK: "TREND#MAJOR", source: "datastore", licence: "Open Government Licence v2.0", series: JSON.stringify(series) });
    for (const r of db.prepare("SELECT lsoa_code, month, major_category, SUM(count) n FROM recent_lsoa_counts GROUP BY lsoa_code, month, major_category ORDER BY lsoa_code, month").iterate() as Iterable<{ lsoa_code: string; month: string; major_category: string; n: number }>) {
      if (r.lsoa_code !== cur) {
        if (cur) yield flush();
        cur = r.lsoa_code;
        series = {};
      }
      (series[r.month] ??= {})[r.major_category] = r.n;
    }
    if (cur) yield flush();
  }
}

// ── All items, in a fixed order; META last ───────────────────────────────────
interface Summary { items: number; cases: number; trials: number; compare: number; lsoa: number; police: number }

function* allItems(meta: Item | null, summary: Summary): Generator<Item> {
  const versions = new Set<string>();
  const attributions = new Set<string>();
  const months = new Set<string>();
  for (const r of db.prepare(policeSql).iterate() as Iterable<Row>) {
    versions.add(r.transform_version);
    attributions.add(r.attribution_text);
    months.add(r.month);
    summary.police++;
    yield toItem(r);
  }
  if (versions.size > 1) fail(`police rows come from ${versions.size} transform versions; rebuild the db first`);

  const caseRows: CaseRow[] = [];
  const caseAttr = new Set<string>();
  if (hasTable("historical_cases")) {
    for (const c of db.prepare("SELECT * FROM historical_cases").iterate() as Iterable<CaseDbRow>) {
      caseRows.push({ street_key: c.street_key, location_label: c.location_label, geocode_confidence: c.geocode_confidence, year: c.year, offence_group: c.offence_group, lat: c.lat, lon: c.lon });
      caseAttr.add(c.attribution_text);
      summary.cases++;
      yield toCaseItem(c);
    }
  }
  // Only trials with a pin on the map can be opened in the app, so only those are loaded.
  if (hasTable("historical_trials")) {
    for (const t of db.prepare("SELECT * FROM historical_trials WHERE trial_id IN (SELECT DISTINCT trial_id FROM historical_cases)").iterate() as Iterable<TrialDbRow>) {
      summary.trials++;
      yield* trialItems(t);
    }
  }

  const police = db.prepare("SELECT category, lat, lon, location_name, count, month FROM recent_area_counts WHERE level = 'street'").all() as PoliceRow[];
  for (const s of buildCompare(caseRows, police)) {
    summary.compare++;
    for (const scope of ["street", "mile"] as const) {
      yield { PK: `STREET#${s.key}`, SK: `COMPARE#${scope.toUpperCase()}`, key: s.key, name: s.name, lat: s.lat, lon: s.lon, months: s.months.join(","), figures: JSON.stringify(s[scope]) };
    }
  }
  for (const it of lsoaItems()) {
    summary.lsoa++;
    yield it;
  }

  if (meta) {
    const btp = db.prepare("SELECT DISTINCT month FROM recent_area_counts WHERE force = 'btp' ORDER BY month").all() as { month: string }[];
    const boundaries = hasTable("boundary_files") ? (db.prepare("SELECT name, path, sha256, licence FROM boundary_files").all() as Record<string, string>[]) : [];
    const pAttr = hasTable("historical_petitions") ? (db.prepare("SELECT DISTINCT attribution_text a FROM historical_petitions").all() as { a: string }[]).map((r) => r.a) : [];
    const dsAttr = hasTable("datastore_resources") ? (db.prepare("SELECT DISTINCT attribution_text a FROM datastore_resources").all() as { a: string }[]).map((r) => r.a) : [];
    const ctxAttr = hasTable("lsoa_context") ? (db.prepare("SELECT DISTINCT attribution_text a FROM lsoa_context UNION SELECT DISTINCT attribution_text FROM boundary_files").all() as { a: string }[]).map((r) => r.a) : [];
    yield {
      ...meta,
      transform_version: [...versions][0] ?? "",
      cases: summary.cases,
      months: [...months].sort().join(","),
      // BTP stopped publishing after these months: later months are "not published", never zero.
      btp_months: btp.map((r) => r.month).join(","),
      attribution: [...attributions].join(" | "),
      attribution_cases: [...caseAttr].join(" | "),
      attribution_petitions: pAttr.join(" | "),
      attribution_context: [...dsAttr, ...ctxAttr].join(" | "),
      boundary_files: JSON.stringify(boundaries),
      loaded_at: new Date().toISOString(),
    };
  }
}

async function dbSha256(path: string): Promise<string> {
  const h = createHash("sha256");
  for await (const chunk of createReadStream(path)) h.update(chunk as Buffer);
  return h.digest("hex");
}

/** First pass: every item is checked, nothing kept but keys. */
async function validate(): Promise<Summary> {
  const summary: Summary = { items: 0, cases: 0, trials: 0, compare: 0, lsoa: 0, police: 0 };
  const keys = new Set<string>();
  let biggest = { key: "", bytes: 0 };
  for (const it of allItems({ PK: "META", SK: "BUILD", db_sha256: "x" }, summary)) {
    const k = `${it.PK}|${it.SK}`;
    if (keys.has(k)) fail(`duplicate key ${k}`);
    keys.add(k);
    const bytes = Buffer.byteLength(JSON.stringify(it), "utf8");
    if (bytes > biggest.bytes) biggest = { key: k, bytes };
    if (bytes > MAX_ITEM_BYTES) fail(`${k} is ${bytes} bytes, over the 400 KB item limit`);
    summary.items++;
    if (summary.items % 500_000 === 0) console.log(`  …${summary.items} items checked`);
  }
  console.log(
    `✓ ${summary.items} items: ${summary.police} police counts, ${summary.cases} cases, ${summary.trials} trials, ` +
      `${summary.compare} Compare streets, ${summary.lsoa} LSOA items. Biggest: ${biggest.key} (${(biggest.bytes / 1024).toFixed(0)} KB)`,
  );
  return summary;
}

// ── Write ─────────────────────────────────────────────────────────────────────
async function main() {
  const checked = await validate();
  if (args["dry-run"]) {
    const sample = allItems(null, { items: 0, cases: 0, trials: 0, compare: 0, lsoa: 0, police: 0 });
    console.log(JSON.stringify([sample.next().value], null, 2));
    console.log("dry run: nothing written");
    return;
  }
  const dbSha = await dbSha256(args.db!);
  const version = (db.prepare("SELECT transform_version v FROM recent_area_counts LIMIT 1").get() as { v: string } | undefined)?.v ?? "unknown";
  const tableName = args.table ?? `casebook-${version.replace(/[^a-zA-Z0-9_.-]/g, "-")}`;
  const raw = new DynamoDBClient({ region: args.region });
  const doc = DynamoDBDocumentClient.from(raw);

  try {
    await raw.send(new DescribeTableCommand({ TableName: tableName }));
    if (args.create) fail(`table ${tableName} already exists; pick a new --table or drop --create`);
  } catch (e) {
    if (!(e instanceof ResourceNotFoundException)) throw e;
    if (!args.create) fail(`table ${tableName} not found; pass --create`);
    await raw.send(new CreateTableCommand({
      TableName: tableName, BillingMode: "PAY_PER_REQUEST",
      AttributeDefinitions: [{ AttributeName: "PK", AttributeType: "S" }, { AttributeName: "SK", AttributeType: "S" }],
      KeySchema: [{ AttributeName: "PK", KeyType: "HASH" }, { AttributeName: "SK", KeyType: "RANGE" }],
      Tags: [{ Key: "project", Value: "sherlock" }],
    }));
    console.log(`… creating ${tableName}`);
    await waitUntilTableExists({ client: raw, maxWaitTime: 120 }, { TableName: tableName });
  }

  let done = 0;
  let sampleCell: { pk: string; n: number } | null = null;
  type Put = { PutRequest: { Item: Item } };
  /** One BatchWrite of up to 25 items, retrying unprocessed items with backoff. */
  const writeBatch = async (items: Put[]) => {
    for (let attempt = 0; items.length; attempt++) {
      if (attempt > 10) fail(`gave up on ${items.length} unprocessed items`);
      if (attempt) await new Promise((r) => setTimeout(r, Math.min(2 ** attempt * 50, 5_000)));
      const res = await doc.send(new BatchWriteCommand({ RequestItems: { [tableName]: items } }));
      items = (res.UnprocessedItems?.[tableName] ?? []) as Put[];
    }
  };
  // Up to CONCURRENCY batches in flight. Puts overwrite by key, so re-running
  // into a partly loaded table is safe.
  const CONCURRENCY = 16;
  const inFlight = new Set<Promise<void>>();
  let failure: unknown = null;
  const send = async (items: Put[]) => {
    const p = writeBatch(items).catch((e) => { failure ??= e; }).finally(() => inFlight.delete(p));
    inFlight.add(p);
    if (inFlight.size >= CONCURRENCY) await Promise.race(inFlight);
    if (failure) throw failure;
  };
  const started = Date.now();
  let batch: Put[] = [];
  // The build item goes in last, after every other write has finished, so the
  // app never sees a build whose items are still loading.
  let buildItem: Item | null = null;
  for (const it of allItems({ PK: "META", SK: "BUILD", db_sha256: dbSha, items: checked.items }, { items: 0, cases: 0, trials: 0, compare: 0, lsoa: 0, police: 0 })) {
    if (it.PK === "META" && it.SK === "BUILD") { buildItem = it; continue; }
    if (String(it.PK).startsWith("CELL#")) {
      if (!sampleCell) sampleCell = { pk: String(it.PK), n: 0 };
      if (sampleCell.pk === it.PK) sampleCell.n++;
    }
    batch.push({ PutRequest: { Item: it } });
    if (batch.length === 25) { await send(batch); batch = []; }
    if (++done % 50_000 === 0) {
      const rate = done / ((Date.now() - started) / 60_000);
      console.log(`  ${done}/${checked.items} (${Math.round(rate)}/min, ~${Math.round((checked.items - done) / rate)} min left)`);
    }
  }
  if (batch.length) await send(batch);
  await Promise.all(inFlight);
  if (failure) throw failure;
  if (!buildItem) fail("no build item was generated");
  await writeBatch([{ PutRequest: { Item: buildItem } }]);
  done++;

  // Spot-check one cell read back as written.
  if (sampleCell) {
    let count = 0;
    let ExclusiveStartKey: Record<string, unknown> | undefined;
    do {
      const res = await doc.send(new QueryCommand({ TableName: tableName, KeyConditionExpression: "PK = :pk", ExpressionAttributeValues: { ":pk": sampleCell.pk }, Select: "COUNT", ExclusiveStartKey }));
      count += res.Count ?? 0;
      ExclusiveStartKey = res.LastEvaluatedKey;
    } while (ExclusiveStartKey);
    if (count < sampleCell.n) fail(`cell ${sampleCell.pk}: read ${count}, expected at least ${sampleCell.n}`);
    console.log(`✓ verified ${sampleCell.pk}: ${count} items`);
  }
  console.log(`✓ loaded ${done} items into ${tableName}`);
  console.log(`  point the app at it: CASEBOOK_TABLE=${tableName}`);
}

main().catch((e) => fail(e instanceof Error ? e.message : String(e)));
