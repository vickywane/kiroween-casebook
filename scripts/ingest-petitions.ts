/**
 * Digital Panopticon: Judges' Reports on Criminals convicted at the Old
 * Bailey, 1784-1827 (figshare 5712118, CC BY 4.0), linked to Old Bailey trials.
 *
 *   yarn ingest:petitions            # find the file through the figshare API, download, link, load
 *   yarn ingest:petitions --offline  # rebuild from data/raw only
 *
 * Needs historical_trials, so run yarn ingest:oldbailey first. Every column
 * is kept in full. Each row's source_url is its National Archives Discovery
 * record. These are 18th and 19th-century records, so names are allowed.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { parseCsvLine } from "./lib/csv";
import { openDb } from "./lib/db";
import { getTransformVersion } from "./lib/provenance";
import { ATTRIBUTION, LICENCE, matchPetition, type TrialPeople } from "./petitions/match";

const { values: args } = parseArgs({
  options: {
    offline: { type: "boolean", default: false },
    db: { type: "string", default: "data/sherlock.db" },
    raw: { type: "string", default: "data/raw/petitions" },
  },
});

const ARTICLE = "https://api.figshare.com/v2/articles/5712118";
const FILE = "dp_jrc_20171218.csv";
export const COLUMNS = [
  "dp_id", "given", "surname", "aliases", "age", "court", "trial_date", "crime", "initial_sentence", "sentence_type",
  "sentence_commuted", "grounds_clemency", "recommendation", "recommendation_type", "additional_info", "doc_description",
  "doc_date", "doc_type", "tna_reference", "tna_discovery_id",
] as const;
const log = (m: string) => console.log(`[petitions] ${m}`);
interface Meta { request: string; retrieved_at: string; sha256: string; md5: string; bytes: number }

async function raw(path: string, url: string): Promise<{ file: string; meta: Meta }> {
  const file = join(args.raw!, path);
  if (existsSync(file) && existsSync(`${file}.meta.json`)) return { file, meta: JSON.parse(readFileSync(`${file}.meta.json`, "utf8")) };
  if (args.offline) throw new Error(`--offline: no raw file at ${file}`);
  const res = await fetch(url, { headers: { "User-Agent": "sherlock-etl/0.1 (hackathon research project)" }, redirect: "follow" });
  if (!res.ok) throw new Error(`GET ${url}: HTTP ${res.status}`);
  const body = Buffer.from(await res.arrayBuffer());
  const meta: Meta = {
    request: `GET ${url}`, retrieved_at: new Date().toISOString(), bytes: body.length,
    sha256: createHash("sha256").update(body).digest("hex"), md5: createHash("md5").update(body).digest("hex"),
  };
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, body);
  writeFileSync(`${file}.meta.json`, JSON.stringify(meta, null, 2));
  return { file, meta };
}

async function main() {
  const startedAt = new Date().toISOString();
  const transformVersion = getTransformVersion();
  const art = await raw("article.json", ARTICLE);
  const article = JSON.parse(readFileSync(art.file, "utf8"));
  if (article.license?.name !== "CC BY 4.0") throw new Error(`licence is now ${article.license?.name}; update LICENCE`);
  const f = (article.files as { name: string; download_url: string; computed_md5: string; size: number }[]).find((x) => x.name === FILE);
  if (!f) throw new Error(`${FILE} is not in figshare article ${article.id}`);
  const csv = await raw(FILE, f.download_url);
  if (csv.meta.md5 !== f.computed_md5) throw new Error(`${FILE}: md5 ${csv.meta.md5} does not match figshare's ${f.computed_md5}`);

  const text = readFileSync(csv.file, "utf8").replace(/^\uFEFF/, "");
  // Fields may hold line breaks inside quotes, so join physical lines until quotes balance.
  const records: string[][] = [];
  let buf = "";
  for (const line of text.split(/\r?\n/)) {
    buf = buf ? `${buf}\n${line}` : line;
    if ((buf.match(/"/g)?.length ?? 0) % 2 === 0) {
      if (buf) records.push(parseCsvLine(buf));
      buf = "";
    }
  }
  if (buf) throw new Error("file ends inside a quoted field");
  const header = records[0];
  for (const c of COLUMNS) if (!header.includes(c)) throw new Error(`missing column ${c}`);
  if (header.length !== COLUMNS.length) throw new Error(`unexpected columns: ${header.filter((h) => !(COLUMNS as readonly string[]).includes(h)).join(", ")}`);
  // Two upstream rows (jrc54, jrc955) have unquoted commas inside
  // additional_info. The 14 columns before it and the 5 after it are fixed,
  // so the extra fields can only belong to additional_info: join them back.
  // Any other shape fails.
  const AI = header.indexOf("additional_info");
  const repaired: string[] = [];
  const rows = records.slice(1).map((r, i) => {
    if (r.length > header.length && AI === 14 && header.length - AI - 1 === 5) {
      const extra = r.length - header.length;
      r = [...r.slice(0, AI), r.slice(AI, AI + extra + 1).join(","), ...r.slice(AI + extra + 1)];
      if (!/^C\d+$/.test(r[header.length - 1])) throw new Error(`row ${i + 2}: repair failed`);
      repaired.push(r[0]);
    }
    if (r.length !== header.length) throw new Error(`row ${i + 2} has ${r.length} fields, expected ${header.length}`);
    return Object.fromEntries(header.map((h, j) => [h, r[j]])) as Record<(typeof COLUMNS)[number], string>;
  });

  const db = openDb(args.db!);
  const trials = db.prepare("SELECT trial_id, date, people_json FROM historical_trials").all() as { trial_id: string; date: string; people_json: string }[];
  if (trials.length === 0) throw new Error("historical_trials is empty: run yarn ingest:oldbailey first");
  const byDate = new Map<string, TrialPeople[]>();
  for (const t of trials) {
    const tp: TrialPeople = { trial_id: t.trial_id, date: t.date, people: JSON.parse(t.people_json) };
    (byDate.get(t.date) ?? byDate.set(t.date, []).get(t.date)!).push(tp);
  }
  const sessions = [...byDate.keys()].sort();

  const counters: Record<string, number> = {};
  const rejects: { dp_id: string; reason: string }[] = [];
  const ins = db.prepare(`INSERT INTO historical_petitions (${COLUMNS.join(", ")}, trial_id, match_method, match_note,
    source, source_url, licence, attribution_text, retrieved_at, upstream_version, transform_version)
    VALUES (${COLUMNS.map((c) => `@${c}`).join(", ")}, @trial_id, @match_method, @match_note,
    'digitalpanopticon', @source_url, @licence, @attribution_text, @retrieved_at, @upstream_version, @transform_version)`);
  db.transaction(() => {
    db.exec("DELETE FROM historical_petitions");
    for (const r of rows) {
      if (!/^C\d+$/.test(r.tna_discovery_id)) { rejects.push({ dp_id: r.dp_id, reason: `bad tna_discovery_id "${r.tna_discovery_id}"` }); continue; }
      if (r.trial_date && !/^\d{4}-\d{2}-\d{2}$/.test(r.trial_date)) { rejects.push({ dp_id: r.dp_id, reason: `bad trial_date "${r.trial_date}"` }); continue; }
      const m = matchPetition(r, byDate, sessions);
      const method = m.trial_id && r.court !== "Old Bailey" ? `${m.method} (court: ${r.court})` : m.method;
      counters[method] = (counters[method] ?? 0) + 1;
      ins.run({
        ...r, trial_id: m.trial_id, match_method: method, match_note: m.note,
        source_url: `https://discovery.nationalarchives.gov.uk/details/r/${r.tna_discovery_id}`,
        licence: LICENCE, attribution_text: ATTRIBUTION, retrieved_at: csv.meta.retrieved_at,
        upstream_version: `figshare:${article.id}v${article.version} md5:${csv.meta.md5}`, transform_version: transformVersion,
      });
    }
  })();
  const linked = db.prepare("SELECT COUNT(*) n, COUNT(DISTINCT trial_id) t FROM historical_petitions WHERE trial_id IS NOT NULL").get() as { n: number; t: number };
  const onMap = db.prepare("SELECT COUNT(DISTINCT p.trial_id) n FROM historical_petitions p JOIN historical_cases c ON c.trial_id = p.trial_id").get() as { n: number };

  const report = {
    source: "petitions", started_at: startedAt, transform_version: transformVersion,
    article: { id: article.id, version: article.version, modified: article.modified_date, licence: article.license },
    rows_in: rows.length, rows_written: rows.length - rejects.length, rejects, repaired_unquoted_commas: repaired,
    by_method: counters, petitions_linked: linked.n, trials_linked: linked.t, linked_trials_on_map: onMap.n,
    with_trial_date: rows.filter((r) => r.trial_date).length,
  };
  const finishedAt = new Date().toISOString();
  db.prepare(`INSERT INTO ingest_runs (source, started_at, finished_at, transform_version, stats_json) VALUES (?, ?, ?, ?, ?)`).run("petitions", startedAt, finishedAt, transformVersion, JSON.stringify(report));
  db.close();
  const out = join("data/reports", `petitions-${finishedAt.replace(/[:.]/g, "-")}.json`);
  writeFileSync(out, JSON.stringify({ ...report, finished_at: finishedAt }, null, 2));
  log(`${rows.length} reports; ${linked.n} linked to ${linked.t} trials (${onMap.n} on the map); ${JSON.stringify(counters)} (report: ${out})`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
