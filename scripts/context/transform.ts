/**
 * Pure helpers for the area context layers: LSOA 2021 and ward boundaries,
 * and the English Indices of Deprivation 2025. No I/O.
 *
 * IMD is a ranking of areas. It is stored as plain context only (rank,
 * decile, population). The IoD "Crime" domain is never read, because using
 * it beside crime counts would be circular.
 */
import { parseCsvLine } from "../lib/csv";

export const IMD_LICENCE = "Open Government Licence v3.0";
export const IMD_ATTRIBUTION =
  "English indices of deprivation 2025, Ministry of Housing, Communities and Local Government. Contains public sector information licensed under the Open Government Licence v3.0.";
export const IMD_PAGE = "https://www.gov.uk/government/statistics/english-indices-of-deprivation-2025";

export const LSOA_LICENCE = "Open Government Licence v2.0";
export const LSOA_ATTRIBUTION =
  "Statistical GIS boundary files for London, London Datastore (GLA). Contains National Statistics data © Crown copyright and database right 2021. Contains OS data © Crown copyright and database right 2021.";
export const WARD_LICENCE = "Open Government Licence v3.0";
export const WARD_ATTRIBUTION =
  "Source: Office for National Statistics licensed under the Open Government Licence v3.0. Contains OS data © Crown copyright and database right 2024.";

/** Columns we keep, matched by their exact header text. */
export const IMD_COLUMNS = {
  lsoa_code: "LSOA code (2021)",
  lsoa_name: "LSOA name (2021)",
  lad_code: "Local Authority District code (2024)",
  lad_name: "Local Authority District name (2024)",
  imd_rank: "Index of Multiple Deprivation (IMD) Rank (where 1 is most deprived)",
  imd_decile: "Index of Multiple Deprivation (IMD) Decile (where 1 is most deprived 10% of LSOAs)",
  population: "Total population: mid 2022",
} as const;

export interface ImdRow {
  lsoa_code: string;
  lsoa_name: string;
  lad_code: string;
  lad_name: string;
  imd_rank: number;
  imd_decile: number;
  population: number;
}

export function imdHeader(line: string): Record<keyof typeof IMD_COLUMNS, number> {
  const cols = parseCsvLine(line.replace(/^\uFEFF/, "").replace(/\r$/, ""));
  const out = {} as Record<keyof typeof IMD_COLUMNS, number>;
  for (const [k, name] of Object.entries(IMD_COLUMNS) as [keyof typeof IMD_COLUMNS, string][]) {
    const i = cols.indexOf(name);
    if (i < 0) throw new Error(`IMD file has no column "${name}"`);
    out[k] = i;
  }
  return out;
}

export function imdRow(line: string, h: ReturnType<typeof imdHeader>): ImdRow {
  const f = parseCsvLine(line.replace(/\r$/, ""));
  const int = (k: keyof typeof IMD_COLUMNS, lo: number, hi: number) => {
    const n = Number(f[h[k]]);
    if (!Number.isInteger(n) || n < lo || n > hi) throw new Error(`bad ${k} "${f[h[k]]}" for ${f[h.lsoa_code]}`);
    return n;
  };
  const code = f[h.lsoa_code];
  if (!/^E01\d{6}$/.test(code)) throw new Error(`bad LSOA code "${code}"`);
  return {
    lsoa_code: code,
    lsoa_name: f[h.lsoa_name],
    lad_code: f[h.lad_code],
    lad_name: f[h.lad_name],
    imd_rank: int("imd_rank", 1, 40000),
    imd_decile: int("imd_decile", 1, 10),
    population: int("population", 0, 100000),
  };
}

/** Share of `codes` found in `known`, and the codes that were missing. */
export function joinRate(codes: Iterable<string>, known: Set<string>) {
  let n = 0;
  const missing: string[] = [];
  for (const c of codes) {
    n++;
    if (!known.has(c)) missing.push(c);
  }
  return { total: n, matched: n - missing.length, rate: n ? (n - missing.length) / n : 1, missing };
}

export function assertJoin(name: string, j: ReturnType<typeof joinRate>, min = 0.999) {
  if (j.rate < min) {
    throw new Error(`${name}: join rate ${(j.rate * 100).toFixed(2)}% is under ${min * 100}% (missing e.g. ${j.missing.slice(0, 5).join(", ")})`);
  }
}

// ── GeoJSON checks ──────────────────────────────────────────────────────────

export const LONDON_BBOX = { minLon: -0.52, maxLon: 0.34, minLat: 51.28, maxLat: 51.70 };

type Pos = number[];
interface Feature { properties: Record<string, unknown>; geometry: { type: string; coordinates: unknown } | null }

function* positions(coords: unknown): Generator<Pos> {
  if (Array.isArray(coords) && typeof coords[0] === "number") yield coords as Pos;
  else if (Array.isArray(coords)) for (const c of coords) yield* positions(c);
}

/**
 * Checks every feature: a polygon geometry, a unique code, every point inside
 * the London box and every ring closed with at least 4 points.
 */
export function checkFeatures(features: Feature[], codeField: string) {
  const problems: string[] = [];
  const codes = new Set<string>();
  for (const f of features) {
    const code = String(f.properties[codeField] ?? "");
    if (!code) problems.push("feature without a code");
    if (codes.has(code)) problems.push(`duplicate code ${code}`);
    codes.add(code);
    const g = f.geometry;
    if (!g || (g.type !== "Polygon" && g.type !== "MultiPolygon")) { problems.push(`${code}: geometry ${g?.type ?? "null"}`); continue; }
    const rings = g.type === "Polygon" ? (g.coordinates as Pos[][]) : (g.coordinates as Pos[][][]).flat();
    for (const r of rings) {
      const a = r[0];
      const b = r[r.length - 1];
      if (r.length < 4 || a[0] !== b[0] || a[1] !== b[1]) problems.push(`${code}: open or short ring`);
    }
    for (const [lon, lat] of positions(g.coordinates)) {
      if (lon < LONDON_BBOX.minLon || lon > LONDON_BBOX.maxLon || lat < LONDON_BBOX.minLat || lat > LONDON_BBOX.maxLat) {
        problems.push(`${code}: point ${lon},${lat} outside London`);
        break;
      }
    }
  }
  return { codes, problems };
}
