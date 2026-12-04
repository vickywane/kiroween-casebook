/**
 * police.uk ETL: download → transform → load.
 *
 *   yarn ingest:police                          # bulk archive: Met, City and BTP, every month in the latest release
 *   yarn ingest:police --verify-parity 2026-09  # also compare City counts with the API path for that month; stop on any gap
 *   yarn ingest:police --source api             # old path: API polygon queries, one force (default City of London)
 *   yarn ingest:police --source api --months 3 --force metropolitan --neighbourhoods <id>,<id>
 *   yarn ingest:police --offline                # rebuild from data/raw only, no network
 *   yarn ingest:police --refresh                # re-download even if raw files exist
 *
 * Archive path (default). police.uk publishes one ZIP a month holding the last
 * 36 months for every force. The ZIP is about 1.7 GB, so only the street CSVs
 * we need are read, with HTTP range requests, straight into data/raw. Crimes
 * are owned by the Met or City neighbourhood whose boundary contains them.
 * The API is still used for neighbourhood lists, boundaries and the crime
 * category names.
 *
 * Stages (see docs/architecture.md):
 *   raw:       data/raw/policeuk/...  exact API responses and archive members + .meta.json sidecars
 *   published: data/sherlock.db       table recent_area_counts
 *   report:    data/reports/policeuk-<timestamp>.json
 */
import { createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
import { openDb, type DB } from "./lib/db";
import { getTransformVersion, sha256 } from "./lib/provenance";
import { extractMember, openRemoteZip, type MemberMeta, type RemoteZip } from "./lib/remote-zip";
import { policeApi, type ApiResponse } from "./policeuk/api";
import { aggregateMonth, boundaryToPoly, pointInPolygon, type AreaCountRow, type CrimeBatch, type PoliceCrime } from "./policeuk/transform";
import {
  categoryMap, MonthAggregator, NeighbourhoodIndex, parseCsvLine, streetHeader,
  type ArchiveSource, type MonthCounters, type Neighbourhood,
} from "./policeuk/archive";
import { OUTCOME_GROUPS } from "./policeuk/outcomes";

const { values: args } = parseArgs({
  options: {
    source: { type: "string", default: "archive" },
    months: { type: "string", default: "12" },
    month: { type: "string" },
    force: { type: "string", default: "city-of-london" },
    neighbourhoods: { type: "string" },
    "verify-parity": { type: "string" },
    offline: { type: "boolean", default: false },
    refresh: { type: "boolean", default: false },
    db: { type: "string", default: "data/sherlock.db" },
    raw: { type: "string", default: "data/raw/policeuk" },
  },
});

const ARCHIVE_URL = "https://data.police.uk/data/archive/latest.zip";
/** Forces whose street files we read. BTP's file is national and is cut to London. */
const ARCHIVE_FORCES = ["metropolitan", "city-of-london", "btp"] as const;
/** Forces whose neighbourhoods own crimes. */
const AREA_FORCES = ["metropolitan", "city-of-london"] as const;

const log = (msg: string) => console.log(`[policeuk] ${msg}`);

interface RawMeta {
  request: string;
  retrieved_at: string;
  sha256: string;
}

/** Returns the raw body for a request, downloading it unless a cached copy exists. */
async function rawFetch(path: string, fetcher: () => Promise<ApiResponse>): Promise<{ body: string; meta: RawMeta }> {
  const file = join(args.raw!, path);
  const metaFile = `${file}.meta.json`;
  const cached = existsSync(file) && existsSync(metaFile);

  if (cached && (!args.refresh || args.offline)) {
    return { body: readFileSync(file, "utf8"), meta: JSON.parse(readFileSync(metaFile, "utf8")) };
  }
  if (args.offline) throw new Error(`--offline: no raw file at ${file}`);

  const res = await fetcher();
  const meta: RawMeta = { request: res.request, retrieved_at: new Date().toISOString(), sha256: sha256(res.body) };
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, res.body);
  writeFileSync(metaFile, JSON.stringify(meta, null, 2));
  return { body: res.body, meta };
}

async function loadNeighbourhoods(force: string, only?: string[]): Promise<(Neighbourhood & { poly: string })[]> {
  const list = JSON.parse(
    (await rawFetch(`neighbourhoods/${force}.json`, () => policeApi.neighbourhoods(force))).body,
  ) as { id: string; name: string }[];
  const chosen = only ? list.filter((n) => only.includes(n.id)) : list;
  if (only && chosen.length !== only.length) {
    const missing = only.filter((w) => !list.some((n) => n.id === w));
    throw new Error(`Unknown neighbourhoods for ${force}: ${missing.join(", ")}`);
  }
  const out: (Neighbourhood & { poly: string })[] = [];
  for (const n of chosen) {
    const b = await rawFetch(`boundaries/${force}/${n.id}.json`, () => policeApi.boundary(force, n.id));
    const { poly, boundary, centroid } = boundaryToPoly(JSON.parse(b.body));
    out.push({ force, id: n.id, name: n.name, poly, boundary, centroid });
  }
  return out;
}

const ROW_COLUMNS = [
  "id", "level", "category", "month", "lat", "lon", "location_name", "count", "force", "neighbourhood",
  "source", "source_url", "source_query", "licence", "attribution_text", "retrieved_at", "upstream_version", "transform_version",
  ...OUTCOME_GROUPS.map((g) => `outcome_${g}`), "outcome_as_of",
];
const insertSql = `INSERT INTO recent_area_counts (${ROW_COLUMNS.join(", ")}) VALUES (${ROW_COLUMNS.map((c) => `@${c}`).join(", ")})`;

function writeRun(db: DB, startedAt: string, transformVersion: string, report: Record<string, unknown>) {
  const finishedAt = new Date().toISOString();
  db.prepare(`INSERT INTO ingest_runs (source, started_at, finished_at, transform_version, stats_json) VALUES (?, ?, ?, ?, ?)`)
    .run("policeuk", startedAt, finishedAt, transformVersion, JSON.stringify(report));
  const reportPath = join("data/reports", `policeuk-${finishedAt.replace(/[:.]/g, "-")}.json`);
  mkdirSync(dirname(reportPath), { recursive: true });
  writeFileSync(reportPath, JSON.stringify({ ...report, finished_at: finishedAt }, null, 2));
  return reportPath;
}

// ── Archive path ─────────────────────────────────────────────────────────────

interface ArchiveIndex {
  release: string;
  url: string;
  etag: string;
  size: number;
  last_modified: string;
  retrieved_at: string;
  /** "YYYY-MM/YYYY-MM-force-street.csv" members we use. */
  members: string[];
}

async function archiveIndex(): Promise<{ index: ArchiveIndex; zip: RemoteZip | null }> {
  const base = join(args.raw!, "archive");
  if (args.offline) {
    const releases = existsSync(base) ? readdirSync(base).filter((d) => /^\d{4}-\d{2}$/.test(d)).sort() : [];
    const rel = releases.at(-1);
    if (!rel || !existsSync(join(base, rel, "index.json"))) throw new Error(`--offline: no archive index under ${base}`);
    return { index: JSON.parse(readFileSync(join(base, rel, "index.json"), "utf8")), zip: null };
  }
  const zip = await openRemoteZip(ARCHIVE_URL);
  const release = /\/(\d{4}-\d{2})\.zip$/.exec(zip.url)?.[1];
  if (!release) throw new Error(`can't read the release month from ${zip.url}`);
  const pattern = new RegExp(`^\\d{4}-\\d{2}/\\d{4}-\\d{2}-(${ARCHIVE_FORCES.join("|")})-street\\.csv$`);
  const index: ArchiveIndex = {
    release,
    url: zip.url,
    etag: zip.etag,
    size: zip.size,
    last_modified: zip.lastModified,
    retrieved_at: new Date().toISOString(),
    members: zip.entries.map((e) => e.name).filter((n) => pattern.test(n)).sort(),
  };
  mkdirSync(join(base, release), { recursive: true });
  writeFileSync(join(base, release, "index.json"), JSON.stringify(index, null, 2));
  return { index, zip };
}

async function runArchive() {
  const startedAt = new Date().toISOString();
  const transformVersion = getTransformVersion();
  const { index, zip } = await archiveIndex();
  const rel = index.release;
  const allMonths = [...new Set(index.members.map((m) => m.slice(0, 7)))].sort();
  const months = args.month ? [args.month] : allMonths;
  if (args.month && !allMonths.includes(args.month)) throw new Error(`release ${rel} has no ${args.month}`);
  log(`archive ${rel}: ${index.members.length} street files, ${allMonths[0]}..${allMonths.at(-1)}; transform ${transformVersion}`);

  // Category names are the same CSV → slug table every month; keep each month's response.
  const nbhds = (await Promise.all(AREA_FORCES.map((f) => loadNeighbourhoods(f)))).flat();
  const nIndex = new NeighbourhoodIndex(nbhds);
  log(`${nbhds.length} neighbourhoods (${AREA_FORCES.map((f) => `${f} ${nbhds.filter((n) => n.force === f).length}`).join(", ")})`);

  const db = openDb(args.db!);
  const insert = db.prepare(insertSql);
  const clear = db.prepare(`DELETE FROM recent_area_counts WHERE source = 'policeuk' AND month = ? AND force = ?`);

  const report = {
    source: "policeuk",
    path: "archive",
    release: rel,
    archive: { url: index.url, etag: index.etag, size: index.size, last_modified: index.last_modified },
    started_at: startedAt,
    transform_version: transformVersion,
    neighbourhoods: Object.fromEntries(AREA_FORCES.map((f) => [f, nbhds.filter((n) => n.force === f).length])),
    months: [] as Record<string, unknown>[],
    forces_not_published: {} as Record<string, string[]>,
    parity: null as unknown,
  };

  let parityRows: AreaCountRow[] | null = null;
  const pending: { month: string; rows: AreaCountRow[]; forces: string[] }[] = [];

  for (const month of months) {
    const cats = categoryMap(
      JSON.parse((await rawFetch(`crime-categories/${month}.json`, () => policeApi.crimeCategories(month))).body),
    );
    const agg = new MonthAggregator(month, nIndex, cats, rel);
    const forces: string[] = [];
    for (const force of ARCHIVE_FORCES) {
      const member = `${month}/${month}-${force}-street.csv`;
      if (!index.members.includes(member)) {
        (report.forces_not_published[force] ??= []).push(month);
        continue;
      }
      forces.push(force);
      const file = join(args.raw!, "archive", rel, member);
      let meta: MemberMeta;
      if (zip) {
        const entry = zip.entries.find((e) => e.name === member)!;
        meta = await extractMember(zip, entry, file, args.refresh);
      } else {
        if (!existsSync(`${file}.meta.json`)) throw new Error(`--offline: no raw file at ${file}`);
        meta = JSON.parse(readFileSync(`${file}.meta.json`, "utf8"));
      }
      const src: ArchiveSource = { force, member, request: meta.request, retrievedAt: meta.retrieved_at, sha256: meta.sha256, release: rel };
      const rl = createInterface({ input: createReadStream(file, "utf8"), crlfDelay: Infinity });
      let col: ReturnType<typeof streetHeader> | null = null;
      for await (const line of rl) {
        if (!col) { col = streetHeader(line); continue; }
        if (line) agg.add(parseCsvLine(line), col, src);
      }
      if (!col) throw new Error(`${member} is empty`);
    }
    const rows = agg.finish(transformVersion);
    const c: MonthCounters = agg.counters;
    if (args["verify-parity"] === month) parityRows = rows;
    pending.push({ month, rows, forces });
    report.months.push({
      month, forces, ...c,
      duplicate_ids: c.duplicate_ids.length, duplicate_id_list: c.duplicate_ids,
      rows: rows.length,
    });
    log(
      `${month}: ${c.rows_in} rows → ${c.counted} counted (${c.duplicate_ids.length} duplicate ids, ${c.no_location} no location,` +
        ` ${c.unowned} outside London's neighbourhoods, ${c.btp_outside_london} BTP outside London) → ${rows.length} rows`,
    );
  }

  if (args["verify-parity"]) {
    if (!parityRows) throw new Error(`--verify-parity ${args["verify-parity"]}: month not in this run`);
    report.parity = await verifyParity(args["verify-parity"], parityRows, nbhds.filter((n) => n.force === "city-of-london"));
    if (!(report.parity as { ok: boolean }).ok) {
      const path = writeRun(db, startedAt, transformVersion, { ...report, status: "stopped: parity failed" });
      db.close();
      throw new Error(`parity failed; nothing written (report: ${path})`);
    }
  }

  // One transaction: a release replaces every month and force it contains.
  // Months that have left the 36-month window are kept as they are.
  db.transaction(() => {
    for (const p of pending) {
      for (const f of p.forces) clear.run(p.month, f);
      for (const r of p.rows) insert.run(r);
    }
  })();
  const path = writeRun(db, startedAt, transformVersion, report);
  db.close();
  log(`done → ${args.db} (report: ${path})`);
}

/**
 * City of London: archive rows for force = city-of-london against the API path
 * for the same month, neighbourhood × category. BTP is compared separately
 * because the API mixes BTP crimes into force queries while the archive keeps
 * them in btp-street.csv. Never adjusts either side.
 */
async function verifyParity(month: string, archiveRows: AreaCountRow[], cityNbhds: (Neighbourhood & { poly: string })[]) {
  const batches: CrimeBatch[] = [];
  for (const a of cityNbhds) {
    const res = await rawFetch(`crimes/${month}/city-of-london/${a.id}.json`, () => policeApi.crimesInPolygon(a.poly, month));
    batches.push({
      force: "city-of-london", neighbourhood: a.id, neighbourhoodName: a.name, month, centroid: a.centroid,
      boundary: a.boundary, crimes: JSON.parse(res.body) as PoliceCrime[], retrievedAt: res.meta.retrieved_at,
      sha256: res.meta.sha256, request: res.meta.request,
    });
  }
  const api = aggregateMonth(batches, "parity");
  const cityIds = new Set(cityNbhds.map((n) => n.id));
  const table = (rows: AreaCountRow[], force: string) => {
    const m = new Map<string, number>();
    for (const r of rows) {
      if (r.level !== "neighbourhood" || r.force !== force || !cityIds.has(r.neighbourhood ?? "")) continue;
      m.set(`${r.neighbourhood}:${r.category}`, r.count);
    }
    return m;
  };
  const compare = (force: string) => {
    const a = table(api.rows, force);
    const b = table(archiveRows, force);
    const diffs: { key: string; api: number; archive: number }[] = [];
    for (const k of new Set([...a.keys(), ...b.keys()])) {
      if ((a.get(k) ?? 0) !== (b.get(k) ?? 0)) diffs.push({ key: k, api: a.get(k) ?? 0, archive: b.get(k) ?? 0 });
    }
    const sum = (m: Map<string, number>) => [...m.values()].reduce((s, v) => s + v, 0);
    return { api_total: sum(a), archive_total: sum(b), diffs };
  };

  const city = compare("city-of-london");
  const btp = compare("btp");
  // Information only, never used to pass: the API has no force field, so the
  // API path labels every non-BTP crime in a City polygon as City of London,
  // while the archive keeps Met-reported crimes as metropolitan. Comparing all
  // non-BTP crimes in City neighbourhoods shows whether that explains the gap.
  const anyForce = (() => {
    const sumBy = (rows: AreaCountRow[], forces: string[]) => {
      const m = new Map<string, number>();
      for (const r of rows) {
        if (r.level !== "neighbourhood" || !forces.includes(r.force) || !cityIds.has(r.neighbourhood ?? "")) continue;
        const k = `${r.neighbourhood}:${r.category}`;
        m.set(k, (m.get(k) ?? 0) + r.count);
      }
      return m;
    };
    const a = sumBy(api.rows, ["city-of-london"]);
    const b = sumBy(archiveRows, ["city-of-london", "metropolitan"]);
    const diffs: { key: string; api: number; archive: number }[] = [];
    for (const k of new Set([...a.keys(), ...b.keys()])) {
      if ((a.get(k) ?? 0) !== (b.get(k) ?? 0)) diffs.push({ key: k, api: a.get(k) ?? 0, archive: b.get(k) ?? 0 });
    }
    return { note: "API city-of-london rows vs archive city-of-london + metropolitan rows in City neighbourhoods", diffs };
  })();
  // Crime IDs behind any City gap: API persistent_id is the CSV Crime ID.
  let ids: { only_api: string[]; only_archive: string[] } | null = null;
  if (city.diffs.length) {
    const apiIds = new Set<string>();
    for (const b of batches) {
      for (const c of b.crimes) {
        const lat = Number(c.location?.latitude);
        const lon = Number(c.location?.longitude);
        if (c.location_type !== "BTP" && c.persistent_id && cityNbhds.some((n) => n.id === b.neighbourhood) &&
            pointInPolygon(lat, lon, b.boundary)) apiIds.add(c.persistent_id);
      }
    }
    const file = join(args.raw!, "archive", readdirSync(join(args.raw!, "archive")).filter((d) => /^\d{4}-\d{2}$/.test(d)).sort().at(-1)!, `${month}/${month}-city-of-london-street.csv`);
    const archIds = new Set<string>();
    const idx = new NeighbourhoodIndex(cityNbhds);
    const lines = readFileSync(file, "utf8").split(/\r?\n/);
    const col = streetHeader(lines[0]);
    for (const line of lines.slice(1)) {
      if (!line) continue;
      const f = parseCsvLine(line);
      const lat = Number(f[col.Latitude]);
      const lon = Number(f[col.Longitude]);
      if (f[col["Crime ID"]] && Number.isFinite(lat) && f[col.Latitude] && idx.find(lat, lon)) archIds.add(f[col["Crime ID"]]);
    }
    ids = {
      only_api: [...apiIds].filter((i) => !archIds.has(i)),
      only_archive: [...archIds].filter((i) => !apiIds.has(i)),
    };
  }
  const ok = city.diffs.length === 0;
  log(`parity ${month}: City API ${city.api_total} vs archive ${city.archive_total}, ${city.diffs.length} differing cells; BTP API ${btp.api_total} vs archive ${btp.archive_total}`);
  log(`parity ${month} (information): City + Met crimes in City neighbourhoods vs API: ${anyForce.diffs.length} differing cells`);
  return { month, ok, city, btp, all_non_btp_forces: anyForce, crime_ids: ids };
}

// ── API path (unchanged behaviour) ───────────────────────────────────────────

async function runApi() {
  const startedAt = new Date().toISOString();
  const transformVersion = getTransformVersion();
  const force = args.force!;

  const dates = await rawFetch("crimes-street-dates.json", () => policeApi.crimeDates());
  const available = (JSON.parse(dates.body) as { date: string }[]).map((d) => d.date).sort().reverse();
  const months = args.month ? [args.month] : available.slice(0, Number(args.months));
  const outcomeAsOf = available[0];
  log(`api: force=${force} months=${months.join(", ")} transform=${transformVersion}`);

  const wanted = args.neighbourhoods?.split(",").map((s) => s.trim());
  const areas = await loadNeighbourhoods(force, wanted);
  log(`${areas.length} neighbourhoods`);

  const db = openDb(args.db!);
  const insert = db.prepare(insertSql);
  // Replacing a whole month means records removed upstream disappear here too.
  const clearMonth = db.prepare(
    `DELETE FROM recent_area_counts WHERE source = 'policeuk' AND month = ? AND (force = ? OR force = 'btp') AND neighbourhood IN (SELECT value FROM json_each(?))`,
  );
  const replaceMonth = db.transaction((month: string, rows: AreaCountRow[]) => {
    clearMonth.run(month, force, JSON.stringify(areas.map((a) => a.id)));
    for (const r of rows) {
      try {
        insert.run(r);
      } catch (err) {
        if ((err as { code?: string }).code !== "SQLITE_CONSTRAINT_PRIMARYKEY") throw err;
        throw new Error(`${r.id} already exists under another neighbourhood (boundaries changed?). Re-run without --neighbourhoods.`);
      }
    }
  });

  const report = { source: "policeuk", path: "api", force, started_at: startedAt, transform_version: transformVersion, months: [] as Record<string, unknown>[] };

  for (const month of months) {
    const batches: CrimeBatch[] = [];
    for (const a of areas) {
      const res = await rawFetch(`crimes/${month}/${force}/${a.id}.json`, () => policeApi.crimesInPolygon(a.poly, month));
      batches.push({
        force, neighbourhood: a.id, neighbourhoodName: a.name, month, centroid: a.centroid, boundary: a.boundary,
        crimes: JSON.parse(res.body) as PoliceCrime[], retrievedAt: res.meta.retrieved_at, sha256: res.meta.sha256, request: res.meta.request,
      });
    }
    const { rows, rejects, crimesSeen, duplicates, outside, unowned } = aggregateMonth(batches, transformVersion, outcomeAsOf);
    replaceMonth(month, rows);
    report.months.push({
      month, crimes_seen: crimesSeen, duplicates, outside_boundary: outside, unowned, rejects: rejects.length,
      rows: rows.length, reject_samples: rejects.slice(0, 20),
    });
    log(`${month}: ${crimesSeen} crimes (${outside} outside their query boundary, ${duplicates} duplicate, ${rejects.length} rejected) → ${rows.length} rows`);
    if (unowned > 0 && !wanted) log(`WARNING ${month}: ${unowned} crimes fall inside no ${force} neighbourhood boundary and were not counted`);
  }

  const path = writeRun(db, startedAt, transformVersion, report);
  db.close();
  log(`done → ${args.db} (report: ${path})`);
}

(args.source === "api" ? runApi() : args.source === "archive" ? runArchive() : Promise.reject(new Error(`--source must be archive or api`)))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
