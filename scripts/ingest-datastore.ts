/**
 * London Datastore ETL: MPS recorded crime by LSOA, by month, back to 2010.
 *
 *   yarn ingest:datastore            # list resources, choose a file per month, download, load
 *   yarn ingest:datastore --offline  # rebuild from data/raw only
 *   yarn ingest:datastore --refresh  # re-download the dataset listing (files are immutable per id)
 *
 * Resource ids change every release and titles repeat, so nothing is
 * hard-coded: every run lists the dataset's resources, reads each LSOA file's
 * header (a 16 KB range request) to learn which months it really holds, and
 * picks the newest file for each month. A month whose column is a stub (under
 * half its neighbours) loses to the next file that has it in full.
 *
 * Stages:
 *   raw:       data/raw/datastore/dataset.json, headers/<id>.csv, files/<id>.csv (+ .meta.json)
 *   published: data/sherlock.db  tables datastore_resources, recent_lsoa_counts (view recent_lsoa_counts_full)
 *   report:    data/reports/datastore-<timestamp>.json
 *
 * The Datastore covers the Metropolitan Police only. Newer files also list
 * LSOAs in the City of London (borough E09000001) holding only Met-recorded
 * crimes there; those rows are left out, because City figures come from
 * police.uk and a Met-only count would read as the City's total.
 */
import { createReadStream, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
import { openDb } from "./lib/db";
import { getTransformVersion, sha256 } from "./lib/provenance";
import {
  ATTRIBUTION, cellCount, candidatesByMonth, chooseMonths, DATASET_URL, LICENCE, lsoaResources, MAJORS, MINOR_TABLE,
  normaliseCategory, parseHeader, splitLine, type Coverage, type Resource,
} from "./datastore/transform";

const { values: args } = parseArgs({
  options: {
    offline: { type: "boolean", default: false },
    refresh: { type: "boolean", default: false },
    db: { type: "string", default: "data/sherlock.db" },
    raw: { type: "string", default: "data/raw/datastore" },
  },
});

const API = "https://data.london.gov.uk/api/dataset/recorded_crime_summary";
const UA = "sherlock-etl/0.1 (hackathon research project)";
const CITY_BOROUGH = /^(E09000001|City of London)$/;
const log = (m: string) => console.log(`[datastore] ${m}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Meta { request: string; retrieved_at: string; sha256: string; bytes: number }

let last = 0;
/** One request every 2 s; Cloudflare answers bursts with "error code: 1015". */
async function get(url: string, range?: string): Promise<Buffer> {
  for (let attempt = 0; ; attempt++) {
    const wait = last + 2000 - Date.now();
    if (wait > 0) await sleep(wait);
    last = Date.now();
    const res = await fetch(url, { headers: { "User-Agent": UA, ...(range ? { Range: range } : {}) }, redirect: "follow" });
    const body = Buffer.from(await res.arrayBuffer());
    const limited = res.status === 429 || body.subarray(0, 20).toString().startsWith("error code: 1015");
    if ((res.ok || res.status === 206) && !limited) return body;
    if (attempt >= 5) throw new Error(`GET ${url}: HTTP ${res.status} ${body.subarray(0, 40)}`);
    await sleep(limited ? 60_000 : 2000 * 2 ** attempt);
  }
}

async function raw(path: string, url: string, range?: string, force = false): Promise<{ file: string; meta: Meta }> {
  const file = join(args.raw!, path);
  const metaFile = `${file}.meta.json`;
  if (existsSync(file) && existsSync(metaFile) && !force) return { file, meta: JSON.parse(readFileSync(metaFile, "utf8")) };
  if (args.offline) throw new Error(`--offline: no raw file at ${file}`);
  const body = await get(url, range);
  const meta: Meta = { request: `GET ${url}${range ? ` Range: ${range}` : ""}`, retrieved_at: new Date().toISOString(), sha256: sha256(body.toString("binary")), bytes: body.length };
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, body);
  writeFileSync(metaFile, JSON.stringify(meta, null, 2));
  return { file, meta };
}

async function lines(file: string, each: (line: string, n: number) => void) {
  const rl = createInterface({ input: createReadStream(file, "utf8"), crlfDelay: Infinity });
  let n = 0;
  for await (const l of rl) each(l, n++);
}

async function main() {
  const startedAt = new Date().toISOString();
  const transformVersion = getTransformVersion();

  const ds = await raw("dataset.json", API, undefined, args.refresh && !args.offline);
  const dataset = JSON.parse(readFileSync(ds.file, "utf8"));
  if (!/version\/2/.test(String(dataset.licence?.url))) throw new Error(`dataset licence is now ${JSON.stringify(dataset.licence)}; update LICENCE`);
  const resources = lsoaResources(dataset);
  log(`${resources.length} LSOA resources listed (dataset updated ${dataset.updatedAt})`);

  // 1. Real coverage from each file's header.
  const coverage: Coverage[] = [];
  const headerErrors: { id: string; error: string }[] = [];
  for (const r of resources) {
    const h = await raw(`headers/${r.id}.csv`, r.url, "bytes=0-16383");
    const first = readFileSync(h.file, "utf8").split("\n")[0];
    try {
      coverage.push({ resource: r, months: [...parseHeader(first).months.values()].sort() });
    } catch (e) {
      headerErrors.push({ id: r.id, error: (e as Error).message.replace(/\0+/g, "<NUL>").slice(0, 160) });
    }
  }
  const cands = candidatesByMonth(coverage);

  // 2. Download the newest file per month; read month totals (London-wide).
  const totals = new Map<string, Map<string, number>>();
  const files = new Map<string, { file: string; meta: Meta }>();
  async function load(r: Resource) {
    if (totals.has(r.id)) return;
    const f = await raw(`files/${r.id}.csv`, r.url);
    if (f.meta.bytes !== r.size && r.size) log(`note: ${r.id} is ${f.meta.bytes} bytes, listing says ${r.size}`);
    files.set(r.id, f);
    const t = new Map<string, number>();
    let header: ReturnType<typeof parseHeader> | null = null;
    await lines(f.file, (l, n) => {
      if (n === 0) { header = parseHeader(l); return; }
      if (!l) return;
      const cols = splitLine(l);
      if (CITY_BOROUGH.test(cols[header!.borough])) return;
      for (const [i, m] of header!.months) t.set(m, (t.get(m) ?? 0) + cellCount(cols[i], `${r.id}:${n}`));
    });
    totals.set(r.id, t);
  }
  for (const [, rs] of cands) await load(rs[0]);

  // 3. Choose; a stub month pulls in the next file for that month and retries.
  let choices;
  for (;;) {
    try {
      choices = chooseMonths(cands, totals);
      break;
    } catch (e) {
      const m = /^month (\d{4}-\d{2})/.exec((e as Error).message)?.[1];
      const next = m ? cands.get(m)!.find((r) => !totals.has(r.id)) : undefined;
      if (!next) throw e;
      log(`${m}: newest file is a stub; trying ${next.id} (${next.updatedAt})`);
      await load(next);
    }
  }
  // The previous release of each chosen file, to report revisions.
  const chosenIds = [...new Set(choices.map((c) => c.resource.id))];
  for (const id of chosenIds) {
    const months = choices.filter((c) => c.resource.id === id).map((c) => c.month);
    const title = resources.find((x) => x.id === id)!.title;
    const prev = cands.get(months[0])!.find((r) => r.id !== id && !chosenIds.includes(r.id) && r.title === title);
    if (prev) await load(prev);
  }
  const revisions: { month: string; chosen: string; chosen_total: number; previous: string; previous_total: number }[] = [];
  for (const c of choices) {
    const prev = cands.get(c.month)!.find((r) => r.id !== c.resource.id && totals.get(r.id)?.has(c.month) && !c.rejectedStubs.some((s) => s.id === r.id));
    if (!prev) continue;
    const pt = totals.get(prev.id)!.get(c.month)!;
    if (pt !== c.total) revisions.push({ month: c.month, chosen: c.resource.id, chosen_total: c.total, previous: prev.id, previous_total: pt });
  }

  // 4. Load the chosen months.
  const db = openDb(args.db!);
  const insRes = db.prepare(`INSERT INTO datastore_resources
    (resource_id, resource_title, resource_updated_at, source, source_url, source_query, licence, attribution_text, retrieved_at, upstream_version, transform_version)
    VALUES (?, ?, ?, 'datastore', ?, ?, ?, ?, ?, ?, ?)`);
  const ins = db.prepare(`INSERT INTO recent_lsoa_counts
    (lsoa_code, month, major_category, minor_category, minor_category_normalised, series_break, count, resource_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);

  const byFile = new Map<string, Set<string>>();
  for (const c of choices) (byFile.get(c.resource.id) ?? byFile.set(c.resource.id, new Set()).get(c.resource.id)!).add(c.month);
  const counters = { cells_read: 0, cells_nonzero_written: 0, city_rows_left_out: 0, rows_read: 0 };
  const lsoas = new Set<string>();
  const minorSeen = new Map<string, { first: string; last: string }>();
  const unknown: string[] = [];

  db.transaction(() => {
    db.exec("DELETE FROM recent_lsoa_counts; DELETE FROM datastore_resources;");
    for (const [id, months] of byFile) {
      const r = resources.find((x) => x.id === id)!;
      const f = files.get(id)!;
      insRes.run(id, r.title, r.updatedAt, r.url, f.meta.request, LICENCE, ATTRIBUTION, f.meta.retrieved_at, `sha256:${f.meta.sha256}`, transformVersion);
      const text = readFileSync(f.file, "utf8").split(/\r?\n/);
      const header = parseHeader(text[0]);
      const cols = [...header.months].filter(([, m]) => months.has(m));
      for (let n = 1; n < text.length; n++) {
        if (!text[n]) continue;
        const v = splitLine(text[n]);
        counters.rows_read++;
        if (CITY_BOROUGH.test(v[header.borough])) { counters.city_rows_left_out++; continue; }
        let cat;
        try {
          cat = normaliseCategory(v[header.major], v[header.minor]);
        } catch (e) {
          unknown.push((e as Error).message);
          continue;
        }
        lsoas.add(v[header.lsoa]);
        for (const [i, m] of cols) {
          counters.cells_read++;
          const k = cellCount(v[i], `${id}:${n}`);
          if (k === 0) continue;
          const s = minorSeen.get(v[header.minor]);
          if (!s) minorSeen.set(v[header.minor], { first: m, last: m });
          else { if (m < s.first) s.first = m; if (m > s.last) s.last = m; }
          ins.run(v[header.lsoa], m, v[header.major], v[header.minor], cat.normalised, cat.seriesBreak ?? null, k, id);
          counters.cells_nonzero_written++;
        }
      }
    }
    if (unknown.length) throw new Error(`unknown categories (nothing written):\n${[...new Set(unknown)].join("\n")}`);
  })();

  // 5. Cross-checks against police.uk (Met, same months), never "fixed".
  const PU_TO_MAJOR: Record<string, string> = {
    burglary: "BURGLARY", robbery: "ROBBERY", drugs: "DRUG OFFENCES", "possession-of-weapons": "POSSESSION OF WEAPONS",
    "criminal-damage-arson": "ARSON AND CRIMINAL DAMAGE", "public-order": "PUBLIC ORDER OFFENCES", "vehicle-crime": "VEHICLE OFFENCES",
    shoplifting: "THEFT", "other-theft": "THEFT", "theft-from-the-person": "THEFT", "bicycle-theft": "THEFT",
  };
  const pu = db.prepare(`SELECT month, category, SUM(count) n FROM recent_area_counts WHERE source='policeuk' AND force='metropolitan' AND level='neighbourhood' GROUP BY month, category`).all() as { month: string; category: string; n: number }[];
  const dsTot = db.prepare(`SELECT month, major_category, SUM(count) n FROM recent_lsoa_counts GROUP BY month, major_category`).all() as { month: string; major_category: string; n: number }[];
  const dsMap = new Map(dsTot.map((r) => [`${r.month}|${r.major_category}`, r.n]));
  const puMap = new Map<string, number>();
  for (const r of pu) {
    const major = PU_TO_MAJOR[r.category];
    if (major) puMap.set(`${r.month}|${major}`, (puMap.get(`${r.month}|${major}`) ?? 0) + r.n);
  }
  const crossCheck: { month: string; major: string; policeuk: number; datastore: number; ratio: number }[] = [];
  for (const [k, n] of puMap) {
    const d = dsMap.get(k);
    if (d === undefined) continue;
    const [month, major] = k.split("|");
    crossCheck.push({ month, major, policeuk: n, datastore: d, ratio: Math.round((n / d) * 1000) / 1000 });
  }
  crossCheck.sort((a, b) => (a.month + a.major < b.month + b.major ? -1 : 1));

  const report = {
    source: "datastore",
    dataset: { url: DATASET_URL, updated_at: dataset.updatedAt, licence: dataset.licence },
    started_at: startedAt,
    transform_version: transformVersion,
    resources_listed: resources.length,
    header_errors: headerErrors,
    months: { first: choices[0].month, last: choices.at(-1)!.month, count: choices.length },
    month_sources: Object.fromEntries([...byFile].map(([id, ms]) => [id, { title: resources.find((x) => x.id === id)!.title, updated_at: resources.find((x) => x.id === id)!.updatedAt, first: [...ms].sort()[0], last: [...ms].sort().at(-1), months: ms.size }])),
    stub_months_rejected: choices.filter((c) => c.rejectedStubs.length).map((c) => ({ month: c.month, chosen: c.resource.id, rejected: c.rejectedStubs })),
    revisions_vs_previous_release: revisions,
    lsoas: lsoas.size,
    ...counters,
    minor_categories: Object.fromEntries([...minorSeen].sort().map(([k, v]) => [k, { ...v, normalised: MINOR_TABLE[k].normalised, series_break: MINOR_TABLE[k].seriesBreak ?? null }])),
    majors: MAJORS,
    cross_check_policeuk_met: crossCheck,
    note: "A missing (lsoa, month, category) cell inside a covered month means 0. Violence is left out of the cross-check: police.uk 'violent-crime' includes sexual offences, which have no Datastore major here.",
  };
  const finishedAt = new Date().toISOString();
  db.prepare(`INSERT INTO ingest_runs (source, started_at, finished_at, transform_version, stats_json) VALUES (?, ?, ?, ?, ?)`)
    .run("datastore", startedAt, finishedAt, transformVersion, JSON.stringify(report));
  db.close();
  const out = join("data/reports", `datastore-${finishedAt.replace(/[:.]/g, "-")}.json`);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify({ ...report, finished_at: finishedAt }, null, 2));
  log(`${choices.length} months ${choices[0].month}..${choices.at(-1)!.month} from ${byFile.size} files; ${counters.cells_nonzero_written} non-zero cells; ${lsoas.size} LSOAs (report: ${out})`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
