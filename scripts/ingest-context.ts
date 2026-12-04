/**
 * Context layers: LSOA 2021 and ward boundaries for the map, and the English
 * Indices of Deprivation 2025 per LSOA.
 *
 *   yarn ingest:context            # download, build public/data/*.topo.json, load lsoa_context
 *   yarn ingest:context --offline  # rebuild from data/raw only
 *
 * Outputs:
 *   public/data/lsoa-2021.topo.json   4,994 London LSOAs, WGS84, simplified with shared borders kept
 *   public/data/wards-2024.topo.json  704 London wards (ONS December 2024)
 *   data/sherlock.db                  tables lsoa_context, boundary_files
 *   data/reports/context-<timestamp>.json
 *
 * The boundary files are static: the app fetches them like any other asset.
 * Their sha256 goes into the build META item through boundary_files.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { gzipSync } from "node:zlib";
import { openDb } from "./lib/db";
import { getTransformVersion, sha256 } from "./lib/provenance";
import {
  assertJoin, checkFeatures, IMD_ATTRIBUTION, IMD_LICENCE, IMD_PAGE, imdHeader, imdRow, joinRate,
  LSOA_ATTRIBUTION, LSOA_LICENCE, WARD_ATTRIBUTION, WARD_LICENCE,
} from "./context/transform";

const { values: args } = parseArgs({
  options: {
    offline: { type: "boolean", default: false },
    db: { type: "string", default: "data/sherlock.db" },
    raw: { type: "string", default: "data/raw/context" },
    out: { type: "string", default: "public/data" },
    /** gzip size budget per boundary file, bytes. */
    budget: { type: "string", default: String(2 * 1024 * 1024) },
  },
});

const UA = "sherlock-etl/0.1 (hackathon research project)";
const log = (m: string) => console.log(`[context] ${m}`);
interface Meta { request: string; retrieved_at: string; sha256: string; bytes: number }

async function raw(path: string, url: string): Promise<{ file: string; meta: Meta }> {
  const file = join(args.raw!, path);
  if (existsSync(file) && existsSync(`${file}.meta.json`)) return { file, meta: JSON.parse(readFileSync(`${file}.meta.json`, "utf8")) };
  if (args.offline) throw new Error(`--offline: no raw file at ${file}`);
  let body: Buffer | null = null;
  for (let attempt = 0; attempt < 4 && !body; attempt++) {
    const res = await fetch(url, { headers: { "User-Agent": UA }, redirect: "follow" });
    if (res.ok) body = Buffer.from(await res.arrayBuffer());
    else if (attempt === 3) throw new Error(`GET ${url}: HTTP ${res.status}`);
    else await new Promise((r) => setTimeout(r, 3000 * 2 ** attempt));
  }
  const meta: Meta = { request: `GET ${url}`, retrieved_at: new Date().toISOString(), sha256: createHash("sha256").update(body!).digest("hex"), bytes: body!.length };
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, body!);
  writeFileSync(`${file}.meta.json`, JSON.stringify(meta, null, 2));
  return { file, meta };
}

function mapshaper(argv: string[]) {
  execFileSync(join("node_modules", ".bin", "mapshaper"), ["-quiet", ...argv], { stdio: ["ignore", "inherit", "inherit"] });
}

function finishBoundary(name: string, geojsonFile: string, codeField: string, nameField: string, topoFile: string) {
  const fc = JSON.parse(readFileSync(geojsonFile, "utf8")) as { features: { properties: Record<string, unknown>; geometry: { type: string; coordinates: unknown } | null }[] };
  const check = checkFeatures(fc.features, codeField);
  if (check.problems.length) throw new Error(`${name}: ${check.problems.length} problems, e.g. ${check.problems.slice(0, 5).join("; ")}`);
  // TopoJSON keeps shared borders as shared arcs, so neighbours never gap or overlap.
  mapshaper(["-i", geojsonFile, "-rename-layers", name, "-o", "format=topojson", "quantization=1e5", topoFile]);
  const buf = readFileSync(topoFile);
  const gz = gzipSync(buf, { level: 9 }).length;
  if (gz > Number(args.budget)) throw new Error(`${name}: ${gz} bytes gzipped is over the ${args.budget} budget`);
  return {
    features: fc.features.length,
    codes: check.codes,
    names: new Map(fc.features.map((f) => [String(f.properties[codeField]), String(f.properties[nameField])])),
    bytes: buf.length,
    gzip_bytes: gz,
    sha256: createHash("sha256").update(buf).digest("hex"),
  };
}

async function main() {
  const startedAt = new Date().toISOString();
  const transformVersion = getTransformVersion();
  const work = join(args.raw!, "work");
  mkdirSync(work, { recursive: true });
  mkdirSync(args.out!, { recursive: true });

  // 1. LSOA 2021 boundaries: 33 borough shapefiles in British National Grid.
  const gis = await raw("gis-dataset.json", "https://data.london.gov.uk/api/dataset/statistical-gis-boundary-files-london");
  const gisDs = JSON.parse(readFileSync(gis.file, "utf8")) as { resources: Record<string, { title: string; url: string }> };
  const lsoaRes = Object.values(gisDs.resources).find((r) => r.title === "statistical-lsoa2021-boundaries-london-borough.zip");
  if (!lsoaRes) throw new Error("LSOA 2021 boundary resource not found in the dataset listing");
  const zip = await raw("lsoa2021-boundaries.zip", lsoaRes.url);
  const shpDir = join(work, "lsoa2021");
  execFileSync("unzip", ["-o", "-q", zip.file, "-d", shpDir]);
  const shps: string[] = [];
  const walk = (d: string) => readdirSync(d, { withFileTypes: true }).forEach((e) => (e.isDirectory() ? walk(join(d, e.name)) : e.name.endsWith(".shp") && shps.push(join(d, e.name))));
  walk(shpDir);
  if (shps.length !== 33) throw new Error(`expected 33 borough shapefiles, found ${shps.length}`);
  const lsoaGeo = join(work, "lsoa-2021.geojson");
  mapshaper([
    "-i", ...shps.sort(), "combine-files", "-merge-layers", "force",
    "-proj", "wgs84", "-rename-fields", "LSOA21CD=lsoa21cd,LSOA21NM=lsoa21nm", "-filter-fields", "LSOA21CD,LSOA21NM",
    "-simplify", "8%", "keep-shapes", "planar", "-clean",
    "-o", "format=geojson", "precision=0.00001", lsoaGeo,
  ]);
  const lsoa = finishBoundary("lsoa2021", lsoaGeo, "LSOA21CD", "LSOA21NM", join(args.out!, "lsoa-2021.topo.json"));
  log(`LSOA 2021: ${lsoa.features} shapes, ${(lsoa.gzip_bytes / 1024).toFixed(0)} KB gzipped`);

  // 2. Wards (ONS December 2024), London only, paginated.
  const base = "https://services1.arcgis.com/ESMARspQHYMw9BZ9/arcgis/rest/services/Wards_December_2024_Boundaries_UK_BGC/FeatureServer/0/query";
  const features: unknown[] = [];
  const pageMetas: Meta[] = [];
  for (let offset = 0, page = 0; ; offset += 1000, page++) {
    const q = new URLSearchParams({
      where: "LAD24CD LIKE 'E09%'", outFields: "WD24CD,WD24NM,LAD24CD,LAD24NM", outSR: "4326", f: "geojson",
      orderByFields: "WD24CD", resultOffset: String(offset), resultRecordCount: "1000",
    });
    const p = await raw(`wards-2024/page-${page}.geojson`, `${base}?${q}`);
    pageMetas.push(p.meta);
    const j = JSON.parse(readFileSync(p.file, "utf8"));
    if (j.error) throw new Error(`ward query failed: ${JSON.stringify(j.error)}`);
    features.push(...j.features);
    if (!(j.exceededTransferLimit || j.properties?.exceededTransferLimit) || j.features.length === 0) break;
  }
  const wardGeo = join(work, "wards-2024.geojson");
  writeFileSync(join(work, "wards-2024-raw.geojson"), JSON.stringify({ type: "FeatureCollection", features }));
  mapshaper(["-i", join(work, "wards-2024-raw.geojson"), "-simplify", "15%", "keep-shapes", "-clean", "-o", "format=geojson", "precision=0.00001", wardGeo]);
  const wards = finishBoundary("wards2024", wardGeo, "WD24CD", "WD24NM", join(args.out!, "wards-2024.topo.json"));
  if (wards.features !== 704) throw new Error(`expected 704 London wards, got ${wards.features}`);
  log(`wards 2024: ${wards.features} shapes, ${(wards.gzip_bytes / 1024).toFixed(0)} KB gzipped`);

  // 3. IMD 2025, File 7, found through the GOV.UK content API.
  const page = await raw("imd2025-content.json", "https://www.gov.uk/api/content/government/statistics/english-indices-of-deprivation-2025");
  const att = (JSON.parse(readFileSync(page.file, "utf8")).details?.attachments ?? []).find((a: { title?: string; url?: string }) =>
    /File 7/i.test(a.title ?? "") && /\.csv$/i.test(a.url ?? ""));
  if (!att) throw new Error("IMD 2025 File 7 CSV not found in the GOV.UK attachments");
  const imd = await raw("imd2025-file7.csv", att.url);
  const lines = readFileSync(imd.file, "utf8").split(/\r?\n/);
  const h = imdHeader(lines[0]);
  const rows = lines.slice(1).filter(Boolean).map((l) => imdRow(l, h));
  if (rows.length < 33000) throw new Error(`IMD file has only ${rows.length} rows`);
  const imdCodes = new Set(rows.map((r) => r.lsoa_code));

  // 4. Joins. Every crime LSOA needs a shape and an IMD row.
  const db = openDb(args.db!);
  const crimeLsoas = (db.prepare("SELECT DISTINCT lsoa_code FROM recent_lsoa_counts").all() as { lsoa_code: string }[]).map((r) => r.lsoa_code);
  const joins = {
    datastore_to_boundaries: joinRate(crimeLsoas, lsoa.codes),
    datastore_to_imd: joinRate(crimeLsoas, imdCodes),
    boundaries_to_imd: joinRate(lsoa.codes, imdCodes),
  };
  if (crimeLsoas.length === 0) log("note: recent_lsoa_counts is empty; run yarn ingest:datastore first for the crime joins");
  else {
    assertJoin("Datastore LSOAs → LSOA 2021 boundaries", joins.datastore_to_boundaries);
    assertJoin("Datastore LSOAs → IMD 2025", joins.datastore_to_imd);
  }
  assertJoin("LSOA 2021 boundaries → IMD 2025", joins.boundaries_to_imd);

  const london = rows.filter((r) => lsoa.codes.has(r.lsoa_code));
  db.transaction(() => {
    db.exec("DELETE FROM lsoa_context; DELETE FROM boundary_files;");
    const ins = db.prepare(`INSERT INTO lsoa_context (lsoa_code, lsoa_name, lad_code, lad_name, imd_rank, imd_decile, population_mid2022,
      source, source_url, licence, attribution_text, retrieved_at, upstream_version, transform_version)
      VALUES (@lsoa_code, @lsoa_name, @lad_code, @lad_name, @imd_rank, @imd_decile, @population,
      'imd2025', @source_url, @licence, @attribution_text, @retrieved_at, @upstream_version, @transform_version)`);
    for (const r of london) {
      ins.run({ ...r, source_url: IMD_PAGE, licence: IMD_LICENCE, attribution_text: IMD_ATTRIBUTION, retrieved_at: imd.meta.retrieved_at, upstream_version: `sha256:${imd.meta.sha256}`, transform_version: transformVersion });
    }
    const bf = db.prepare(`INSERT INTO boundary_files (name, path, features, bytes, gzip_bytes, sha256, source, source_url, licence, attribution_text, retrieved_at, upstream_version, transform_version)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    bf.run("lsoa2021", "/data/lsoa-2021.topo.json", lsoa.features, lsoa.bytes, lsoa.gzip_bytes, lsoa.sha256, "datastore-gis", lsoaRes.url, LSOA_LICENCE, LSOA_ATTRIBUTION, zip.meta.retrieved_at, `sha256:${zip.meta.sha256}`, transformVersion);
    bf.run("wards2024", "/data/wards-2024.topo.json", wards.features, wards.bytes, wards.gzip_bytes, wards.sha256, "ons", base, WARD_LICENCE, WARD_ATTRIBUTION, pageMetas[0].retrieved_at, `sha256:${sha256(pageMetas.map((m) => m.sha256).join(","))}`, transformVersion);
  })();

  const decile = Object.fromEntries([...Array(10)].map((_, i) => [i + 1, london.filter((r) => r.imd_decile === i + 1).length]));
  const report = {
    source: "context",
    started_at: startedAt,
    transform_version: transformVersion,
    lsoa_boundaries: { features: lsoa.features, bytes: lsoa.bytes, gzip_bytes: lsoa.gzip_bytes, sha256: lsoa.sha256, shapefiles: shps.length },
    wards: { features: wards.features, bytes: wards.bytes, gzip_bytes: wards.gzip_bytes, sha256: wards.sha256, pages: pageMetas.length },
    imd: { url: att.url, rows_england: rows.length, rows_london: london.length, london_by_decile: decile },
    joins: Object.fromEntries(Object.entries(joins).map(([k, j]) => [k, { total: j.total, matched: j.matched, rate: j.rate, missing: j.missing.slice(0, 20) }])),
  };
  const finishedAt = new Date().toISOString();
  db.prepare(`INSERT INTO ingest_runs (source, started_at, finished_at, transform_version, stats_json) VALUES (?, ?, ?, ?, ?)`).run("context", startedAt, finishedAt, transformVersion, JSON.stringify(report));
  db.close();
  const out = join("data/reports", `context-${finishedAt.replace(/[:.]/g, "-")}.json`);
  writeFileSync(out, JSON.stringify({ ...report, finished_at: finishedAt }, null, 2));
  log(`IMD: ${london.length} London LSOAs; joins ${Object.entries(joins).map(([k, j]) => `${k} ${(j.rate * 100).toFixed(2)}%`).join(", ")} (report: ${out})`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
