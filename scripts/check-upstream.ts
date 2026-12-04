/**
 * Read-only check for new upstream releases. Small metadata requests only:
 * no downloads, no database writes.
 *
 *   yarn check:upstream
 */
import Database from "better-sqlite3";
import { existsSync } from "node:fs";

const UA = "sherlock-etl/0.1 (hackathon research project)";
const get = async (url: string, method = "GET") => fetch(url, { method, redirect: "follow", headers: { "User-Agent": UA } });

async function main() {
  const db = existsSync("data/sherlock.db") ? new Database("data/sherlock.db", { readonly: true }) : null;
  const q = <T>(sql: string): T | undefined => {
    try { return db?.prepare(sql).get() as T; } catch { return undefined; }
  };
  const lastRun = (source: string) => q<{ s: string }>(`SELECT stats_json s FROM ingest_runs WHERE source = '${source}' ORDER BY id DESC LIMIT 1`)?.s;
  const lines: string[] = [];

  // police.uk
  const head = await get("https://data.police.uk/data/archive/latest.zip", "HEAD");
  const release = /(\d{4}-\d{2})\.zip$/.exec(head.url)?.[1];
  const dates = (await (await get("https://data.police.uk/api/crimes-street-dates")).json()) as { date: string }[];
  const apiLatest = dates.map((d) => d.date).sort().at(-1);
  const dbLatest = q<{ m: string }>("SELECT MAX(month) m FROM recent_area_counts WHERE source = 'policeuk'")?.m;
  const dbRelease = q<{ r: string }>("SELECT MAX(outcome_as_of) r FROM recent_area_counts")?.r;
  lines.push(`police.uk: archive ${release} (db has release ${dbRelease ?? "none"}), API latest month ${apiLatest} (db latest ${dbLatest ?? "none"})${release && dbRelease && release > dbRelease ? "  → NEW: yarn ingest:police" : ""}`);

  // London Datastore
  const ds = (await (await get("https://data.london.gov.uk/api/dataset/recorded_crime_summary")).json()) as { updatedAt: string; resources: Record<string, { title: string; check_timestamp?: string }> };
  const newest = Object.values(ds.resources).filter((r) => /LSOA Level Crime/.test(r.title)).map((r) => r.check_timestamp ?? "").sort().at(-1);
  const dsRun = lastRun("datastore");
  const dsUsed = dsRun ? (JSON.parse(dsRun).dataset?.updated_at as string) : undefined;
  lines.push(`London Datastore: dataset updated ${ds.updatedAt}, newest LSOA file ${newest} (last ingest saw ${dsUsed ?? "none"})${dsUsed && ds.updatedAt > dsUsed ? "  → NEW: yarn ingest:datastore --refresh" : ""}`);

  // IMD 2025
  const imd = (await (await get("https://www.gov.uk/api/content/government/statistics/english-indices-of-deprivation-2025")).json()) as { public_updated_at: string };
  lines.push(`IMD 2025 page: updated ${imd.public_updated_at}`);

  // Digital Panopticon
  const fig = (await (await get("https://api.figshare.com/v2/articles/5712118")).json()) as { version: number; modified_date: string };
  const pRun = lastRun("petitions");
  const pUsed = pRun ? JSON.parse(pRun).article?.version : undefined;
  lines.push(`Digital Panopticon judges' reports: figshare v${fig.version}, modified ${fig.modified_date} (db has v${pUsed ?? "none"})`);

  console.log(lines.join("\n"));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
