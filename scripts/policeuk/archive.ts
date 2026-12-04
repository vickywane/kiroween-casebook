/**
 * Pure transform for the police.uk monthly bulk archive (street CSVs).
 * No I/O here: the ingest script streams CSV lines in, this module turns them
 * into the same `recent_area_counts` rows the API path makes, plus outcome
 * counts. Unknown categories or outcome values throw, so a run can't publish
 * data we haven't mapped.
 */
import { parseCsvLine } from "../lib/csv";
export { parseCsvLine } from "../lib/csv";
import { pointInPolygon, LICENCE, ATTRIBUTION, SOURCE_URL, type AreaCountRow } from "./transform";
import { emptyOutcomes, outcomeColumns, outcomeGroup, UnknownValueError, type OutcomeCounts, type OutcomeGroup } from "./outcomes";

/** An outcome that says what happened, as opposed to "unavailable" or blank. */
const INFORMATIVE = (g: OutcomeGroup) => g !== "unavailable" && g !== "none";
export { OUTCOME_TABLE, OUTCOME_GROUPS, outcomeGroup, UnknownValueError } from "./outcomes";

// ── CSV ──────────────────────────────────────────────────────────────────────

export const STREET_COLUMNS = [
  "Crime ID", "Month", "Reported by", "Falls within", "Longitude", "Latitude", "Location",
  "LSOA code", "LSOA name", "Crime type", "Last outcome category", "Context",
] as const;

/** Checks the header (a byte-order mark is allowed) and returns column positions. */
export function streetHeader(line: string): Record<(typeof STREET_COLUMNS)[number], number> {
  const cols = parseCsvLine(line.replace(/^\uFEFF/, ""));
  const idx = {} as Record<(typeof STREET_COLUMNS)[number], number>;
  for (const c of STREET_COLUMNS) {
    const i = cols.indexOf(c);
    if (i < 0) throw new Error(`street CSV is missing column "${c}" (header: ${cols.join(",")})`);
    idx[c] = i;
  }
  return idx;
}

// ── Mappings ─────────────────────────────────────────────────────────────────

/** CSV "Crime type" name → API slug, built from GET /api/crime-categories. */
export function categoryMap(categories: { url: string; name: string }[]): Map<string, string> {
  const m = new Map<string, string>();
  for (const c of categories) if (c.url !== "all-crime") m.set(c.name, c.url);
  if (m.size < 10) throw new Error(`crime-categories returned only ${m.size} categories`);
  return m;
}

// ── Neighbourhoods ───────────────────────────────────────────────────────────

export interface Neighbourhood {
  force: string;
  id: string;
  name: string;
  boundary: [number, number][];
  centroid: { lat: number; lon: number };
}

/** Point → owning neighbourhood, with a bounding-box prefilter. */
export class NeighbourhoodIndex {
  private items: (Neighbourhood & { minLat: number; maxLat: number; minLon: number; maxLon: number })[];
  constructor(nbhds: Neighbourhood[]) {
    // Stable order: owner of a point on a shared border never depends on input order.
    this.items = [...nbhds]
      .sort((a, b) => (a.force + a.id < b.force + b.id ? -1 : 1))
      .map((n) => {
        const lats = n.boundary.map((p) => p[0]);
        const lons = n.boundary.map((p) => p[1]);
        return { ...n, minLat: Math.min(...lats), maxLat: Math.max(...lats), minLon: Math.min(...lons), maxLon: Math.max(...lons) };
      });
  }
  /** Prefers a neighbourhood of `preferForce`, so a force's crimes stay in its own areas when boundaries overlap. */
  find(lat: number, lon: number, preferForce?: string): Neighbourhood | null {
    let other: Neighbourhood | null = null;
    for (const n of this.items) {
      if (lat < n.minLat || lat > n.maxLat || lon < n.minLon || lon > n.maxLon) continue;
      if (!pointInPolygon(lat, lon, n.boundary)) continue;
      if (!preferForce || n.force === preferForce) return n;
      other ??= n;
    }
    return other;
  }
}

// ── Aggregation ──────────────────────────────────────────────────────────────

/** CSV file stem → force id used in rows ("metropolitan", "city-of-london", "btp"). */
export interface ArchiveSource {
  force: string;
  member: string;
  request: string;
  retrievedAt: string;
  sha256: string;
  release: string;
}

export type ArchiveRow = AreaCountRow;

export interface MonthCounters {
  rows_in: number;
  counted: number;
  asb_without_id: number;
  /** Non-ASB rows with an empty Crime ID: counted, but can't be de-duplicated. */
  crime_without_id: number;
  /**
   * IDs seen again with the same crime type: one crime listed twice. It is
   * counted once. "identical" rows repeat it exactly; "differing" rows give
   * another outcome or place.
   */
  duplicate_ids: string[];
  duplicates_identical: number;
  duplicates_differing: number;
  /** Of the differing ones, how many replaced an "unavailable" or empty outcome with a real one. */
  duplicates_outcome_upgraded: number;
  /**
   * Rows that share a Crime ID with an earlier row of another crime type. One
   * incident can hold several offences (e.g. shoplifting and violence), and
   * counting them separately matches the London Datastore better, so each is
   * counted.
   */
  same_id_other_type: number;
  no_location: number;
  /** Inside no Met or City neighbourhood (outside London, or a boundary gap). */
  unowned: number;
  /** BTP rows dropped because they are outside London's neighbourhoods. */
  btp_outside_london: number;
  /** Crimes reported by one force but inside another force's neighbourhood. */
  owned_by_other_force: number;
  wrong_month: number;
  by_force: Record<string, number>;
}

export class MonthAggregator {
  readonly counters: MonthCounters = {
    rows_in: 0, counted: 0, asb_without_id: 0, crime_without_id: 0, duplicate_ids: [], duplicates_identical: 0, duplicates_differing: 0,
    duplicates_outcome_upgraded: 0, same_id_other_type: 0, no_location: 0,
    unowned: 0, btp_outside_london: 0, owned_by_other_force: 0, wrong_month: 0, by_force: {},
  };
  /** "Crime ID|crime type" → the row kept for it, and where it was counted (if it was). */
  private seen = new Map<string, { place: string; outcome: string; group: OutcomeGroup; sKey: string | null; nKey: string | null }>();
  private idTypes = new Map<string, string>();
  private street = new Map<string, { n: Neighbourhood; src: ArchiveSource; lat: number; lon: number; name: string; force: string; category: string; key: string; count: number; out: OutcomeCounts }>();
  private nbhd = new Map<string, { n: Neighbourhood; src: ArchiveSource; force: string; category: string; count: number; out: OutcomeCounts }>();

  constructor(
    readonly month: string,
    private index: NeighbourhoodIndex,
    private categories: Map<string, string>,
    private outcomeAsOf: string,
  ) {}

  /** One CSV data line. `src.force` is the file's force. */
  add(fields: string[], col: ReturnType<typeof streetHeader>, src: ArchiveSource) {
    const c = this.counters;
    c.rows_in++;
    const id = fields[col["Crime ID"]];
    const type = fields[col["Crime type"]];
    const slug = this.categories.get(type);
    if (!slug) throw new UnknownValueError(`unknown police.uk crime type "${type}" in ${src.member}`);
    const group = outcomeGroup(fields[col["Last outcome category"]]);

    if (fields[col.Month] !== this.month) { c.wrong_month++; return; }
    let kept: { place: string; outcome: string; group: OutcomeGroup; sKey: string | null; nKey: string | null } | null = null;
    if (id) {
      const place = [fields[col.Latitude], fields[col.Longitude], fields[col.Location]].join("|");
      const outcome = fields[col["Last outcome category"]];
      const key = `${id}|${type}`;
      const first = this.seen.get(key);
      if (first) {
        c.duplicate_ids.push(id);
        if (first.place === place && first.outcome === outcome) { c.duplicates_identical++; return; }
        c.duplicates_differing++;
        // Same crime, same place: keep a real outcome over "unavailable" or none.
        if (first.place === place && !INFORMATIVE(first.group) && INFORMATIVE(group)) {
          if (first.sKey && first.nKey) {
            const s = this.street.get(first.sKey)!;
            const g = this.nbhd.get(first.nKey)!;
            s.out[first.group]--; s.out[group]++;
            g.out[first.group]--; g.out[group]++;
          }
          first.outcome = outcome;
          first.group = group;
          c.duplicates_outcome_upgraded++;
        }
        return;
      }
      const otherType = this.idTypes.get(id);
      if (otherType === undefined) this.idTypes.set(id, type);
      else if (otherType !== type) c.same_id_other_type++;
      kept = { place, outcome, group, sKey: null, nKey: null };
      this.seen.set(key, kept);
    } else if (slug === "anti-social-behaviour") c.asb_without_id++;
    else c.crime_without_id++;

    const lat = Number(fields[col.Latitude]);
    const lon = Number(fields[col.Longitude]);
    const location = fields[col.Location];
    if (!fields[col.Latitude] || !Number.isFinite(lat) || !Number.isFinite(lon) || !location) { c.no_location++; return; }

    const force = src.force;
    const n = this.index.find(lat, lon, force === "btp" ? undefined : force);
    if (!n) {
      if (force === "btp") c.btp_outside_london++;
      else c.unowned++;
      return;
    }
    if (force !== "btp" && n.force !== force) c.owned_by_other_force++;
    c.counted++;
    c.by_force[force] = (c.by_force[force] ?? 0) + 1;

    const la = lat.toFixed(6);
    const lo = lon.toFixed(6);
    const key = `${force}:${la},${lo}:${slugify(location)}`;
    const sKey = `${key}:${slug}`;
    let s = this.street.get(sKey);
    if (!s) {
      s = { n, src, lat: Number(la), lon: Number(lo), name: location, force, category: slug, key, count: 0, out: emptyOutcomes() };
      this.street.set(sKey, s);
    } else if (s.n !== n) {
      // Same rounded point in two neighbourhoods can't happen with point ownership.
      throw new Error(`${sKey} owned by two neighbourhoods`);
    }
    s.count++;
    s.out[group]++;

    const nKey = `${force}:${n.id}:${slug}`;
    let g = this.nbhd.get(nKey);
    if (!g) {
      g = { n, src, force, category: slug, count: 0, out: emptyOutcomes() };
      this.nbhd.set(nKey, g);
    }
    g.count++;
    g.out[group]++;
    if (kept) { kept.sKey = sKey; kept.nKey = nKey; }
  }

  finish(transformVersion: string): ArchiveRow[] {
    const month = this.month;
    const base = (src: ArchiveSource) => ({
      month,
      source: "policeuk",
      source_url: SOURCE_URL,
      source_query: src.request,
      licence: LICENCE,
      attribution_text: ATTRIBUTION,
      retrieved_at: src.retrievedAt,
      upstream_version: `archive:${src.release} sha256:${src.sha256}`,
      transform_version: transformVersion,
      outcome_as_of: this.outcomeAsOf,
    });
    const outCols = outcomeColumns;

    const rows: ArchiveRow[] = [];
    const sums = new Map<string, number>();
    for (const s of this.street.values()) {
      rows.push({
        ...base(s.src),
        id: `policeuk:street:${month}:${s.key}:${s.category}`,
        level: "street",
        category: s.category,
        lat: s.lat,
        lon: s.lon,
        location_name: s.name,
        count: s.count,
        force: s.force,
        neighbourhood: s.n.id,
        ...outCols(s.out),
      });
      const k = `${s.force}:${s.n.id}:${s.category}`;
      sums.set(k, (sums.get(k) ?? 0) + s.count);
    }
    for (const [k, g] of this.nbhd) {
      if (sums.get(k) !== g.count) throw new Error(`street rows don't add up to the total for ${k}`);
      rows.push({
        ...base(g.src),
        id: `policeuk:neighbourhood:${month}:${g.force}:${g.n.id}:${g.category}`,
        level: "neighbourhood",
        category: g.category,
        lat: g.n.centroid.lat,
        lon: g.n.centroid.lon,
        location_name: g.n.name,
        count: g.count,
        force: g.force,
        neighbourhood: g.n.id,
        ...outCols(g.out),
      });
    }
    return rows;
  }
}

/** "On or near St. Paul's Churchyard" → "on-or-near-st-paul-s-churchyard" */
export function slugify(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}
