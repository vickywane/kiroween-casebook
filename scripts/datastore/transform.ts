/**
 * Pure helpers for the London Datastore "MPS Recorded Crime: Geographic
 * Breakdown" LSOA files. No I/O. The files are wide (one column per month),
 * their resource ids change every release, titles repeat, and the category
 * wording has changed over time, so every decision here is explicit.
 */

import { parseCsvLine } from "../lib/csv";

export const LICENCE = "Open Government Licence v2.0";
export const ATTRIBUTION =
  "Contains Metropolitan Police Service data from the London Datastore (Greater London Authority), licensed under the Open Government Licence v2.0.";
export const DATASET_URL = "https://data.london.gov.uk/dataset/recorded_crime_summary";

export interface Resource {
  id: string;
  title: string;
  url: string;
  /** check_timestamp from the dataset API: when this file was published. */
  updatedAt: string;
  size: number;
}

/** LSOA-level resources from the dataset API response, newest first. */
export function lsoaResources(dataset: { resources: Record<string, Record<string, unknown>> }): Resource[] {
  return Object.entries(dataset.resources)
    .filter(([, r]) => /LSOA Level Crime/i.test(String(r.title)) && String(r.format).toLowerCase() === "csv")
    .map(([id, r]) => ({
      id,
      title: String(r.title),
      url: String(r.url),
      updatedAt: String(r.check_timestamp ?? ""),
      size: Number(r.check_size ?? 0),
    }))
    .filter((r) => r.updatedAt)
    .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : a.id < b.id ? 1 : -1));
}

export interface Header {
  lsoa: number;
  name: number;
  borough: number;
  major: number;
  minor: number;
  /** column index → "YYYY-MM", in the file's own (not always sorted) order. */
  months: Map<number, string>;
  /** "Major Category/Minor Category" (older) or "Group/SubGroup" (newer). */
  layout: "major-minor" | "group-subgroup";
}

/** Reads a header line. Strips a byte-order mark and maps every column by name. */
export function parseHeader(line: string): Header {
  const cols = line.replace(/^\uFEFF/, "").replace(/\r$/, "").split(",").map((c) => c.trim());
  const at = (name: string) => cols.indexOf(name);
  const layout = at("Major Category") >= 0 ? "major-minor" : at("Group") >= 0 ? "group-subgroup" : null;
  if (!layout) throw new Error(`unrecognised header: ${cols.slice(0, 6).join(",")}`);
  const h: Header = {
    lsoa: at("LSOA Code"),
    name: at("LSOA Name"),
    borough: at("Borough"),
    major: layout === "major-minor" ? at("Major Category") : at("Group"),
    minor: layout === "major-minor" ? at("Minor Category") : at("SubGroup"),
    months: new Map(),
    layout,
  };
  for (const [k, v] of Object.entries(h)) if (typeof v === "number" && v < 0) throw new Error(`header has no ${k} column`);
  cols.forEach((c, i) => {
    if (/^\d{6}$/.test(c)) {
      const m = Number(c.slice(4));
      if (m < 1 || m > 12) throw new Error(`bad month column ${c}`);
      h.months.set(i, `${c.slice(0, 4)}-${c.slice(4)}`);
    } else if (![h.lsoa, h.name, h.borough, h.major, h.minor].includes(i)) {
      throw new Error(`unexpected column "${c}"`);
    }
  });
  if (h.months.size === 0) throw new Error("header has no month columns");
  return h;
}

/** One data line. Some category names are quoted because they hold a comma. */
export function splitLine(line: string): string[] {
  return parseCsvLine(line.replace(/\r$/, ""));
}

export function cellCount(v: string, where: string): number {
  if (v === "") return 0;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0) throw new Error(`bad count "${v}" at ${where}`);
  return n;
}

// ── Categories ───────────────────────────────────────────────────────────────

export const MAJORS = [
  "ARSON AND CRIMINAL DAMAGE", "BURGLARY", "DRUG OFFENCES", "MISCELLANEOUS CRIMES AGAINST SOCIETY",
  "POSSESSION OF WEAPONS", "PUBLIC ORDER OFFENCES", "ROBBERY", "THEFT", "VEHICLE OFFENCES", "VIOLENCE AGAINST THE PERSON",
] as const;

/**
 * Every minor category seen, its normalised name, and whether that name joins
 * several wordings (a series break: counts before and after the change are not
 * like for like). Unknown minors fail the run.
 */
export const MINOR_TABLE: Record<string, { major: (typeof MAJORS)[number]; normalised: string; seriesBreak?: string }> = {
  ARSON: { major: "ARSON AND CRIMINAL DAMAGE", normalised: "ARSON" },
  "CRIMINAL DAMAGE": { major: "ARSON AND CRIMINAL DAMAGE", normalised: "CRIMINAL DAMAGE" },
  "BURGLARY IN A DWELLING": { major: "BURGLARY", normalised: "RESIDENTIAL BURGLARY", seriesBreak: "burglary wording changed over time" },
  "DOMESTIC BURGLARY": { major: "BURGLARY", normalised: "RESIDENTIAL BURGLARY", seriesBreak: "burglary wording changed over time" },
  "BURGLARY - RESIDENTIAL": { major: "BURGLARY", normalised: "RESIDENTIAL BURGLARY", seriesBreak: "burglary wording changed over time" },
  "RES BURGLARY OF A HOME": { major: "BURGLARY", normalised: "RESIDENTIAL BURGLARY", seriesBreak: "burglary wording changed over time" },
  "RES BURGLARY OF UNCONNECTED BUILDING": { major: "BURGLARY", normalised: "RESIDENTIAL BURGLARY", seriesBreak: "burglary wording changed over time" },
  "BURGLARY BUSINESS AND COMMUNITY": { major: "BURGLARY", normalised: "BUSINESS AND COMMUNITY BURGLARY" },
  "POSSESSION OF DRUGS": { major: "DRUG OFFENCES", normalised: "POSSESSION OF DRUGS" },
  "TRAFFICKING OF DRUGS": { major: "DRUG OFFENCES", normalised: "TRAFFICKING OF DRUGS" },
  "MISC CRIMES AGAINST SOCIETY": { major: "MISCELLANEOUS CRIMES AGAINST SOCIETY", normalised: "MISC CRIMES AGAINST SOCIETY" },
  "POSSESSION OF WEAPONS": { major: "POSSESSION OF WEAPONS", normalised: "POSSESSION OF WEAPONS" },
  "OTHER OFFENCES PUBLIC ORDER": { major: "PUBLIC ORDER OFFENCES", normalised: "OTHER OFFENCES PUBLIC ORDER" },
  "PUBLIC FEAR ALARM OR DISTRESS": { major: "PUBLIC ORDER OFFENCES", normalised: "PUBLIC FEAR, ALARM OR DISTRESS" },
  "PUBLIC FEAR, ALARM OR DISTRESS": { major: "PUBLIC ORDER OFFENCES", normalised: "PUBLIC FEAR, ALARM OR DISTRESS" },
  "RACE OR RELIGIOUS AGG PUBLIC FEAR": { major: "PUBLIC ORDER OFFENCES", normalised: "RACE OR RELIGIOUS AGG PUBLIC FEAR" },
  "VIOLENT DISORDER": { major: "PUBLIC ORDER OFFENCES", normalised: "VIOLENT DISORDER" },
  "ROBBERY OF BUSINESS PROPERTY": { major: "ROBBERY", normalised: "ROBBERY OF BUSINESS PROPERTY" },
  "ROBBERY OF PERSONAL PROPERTY": { major: "ROBBERY", normalised: "ROBBERY OF PERSONAL PROPERTY" },
  "BICYCLE THEFT": { major: "THEFT", normalised: "BICYCLE THEFT" },
  "OTHER THEFT": { major: "THEFT", normalised: "OTHER THEFT" },
  SHOPLIFTING: { major: "THEFT", normalised: "SHOPLIFTING" },
  "THEFT FROM THE PERSON": { major: "THEFT", normalised: "THEFT FROM THE PERSON" },
  "AGGRAVATED VEHICLE TAKING": { major: "VEHICLE OFFENCES", normalised: "AGGRAVATED VEHICLE TAKING" },
  "INTERFERING WITH A MOTOR VEHICLE": { major: "VEHICLE OFFENCES", normalised: "INTERFERING WITH A MOTOR VEHICLE" },
  "THEFT FROM A VEHICLE": { major: "VEHICLE OFFENCES", normalised: "THEFT FROM A VEHICLE" },
  "THEFT OR UNAUTH TAKING OF A MOTOR VEH": { major: "VEHICLE OFFENCES", normalised: "THEFT OR UNAUTH TAKING OF A MOTOR VEH" },
  "DEATH SERIOUS INJURY ILLEGAL DRIVING": { major: "VIOLENCE AGAINST THE PERSON", normalised: "DEATH SERIOUS INJURY ILLEGAL DRIVING", seriesBreak: "added to the dataset partway through" },
  HOMICIDE: { major: "VIOLENCE AGAINST THE PERSON", normalised: "HOMICIDE" },
  "STALKING AND HARASSMENT": { major: "VIOLENCE AGAINST THE PERSON", normalised: "STALKING AND HARASSMENT", seriesBreak: "added to the dataset partway through" },
  "VIOLENCE WITH INJURY": { major: "VIOLENCE AGAINST THE PERSON", normalised: "VIOLENCE WITH INJURY" },
  "VIOLENCE WITHOUT INJURY": { major: "VIOLENCE AGAINST THE PERSON", normalised: "VIOLENCE WITHOUT INJURY" },
};

export class UnknownCategoryError extends Error {}

export function normaliseCategory(major: string, minor: string) {
  const e = MINOR_TABLE[minor];
  if (!e) throw new UnknownCategoryError(`unknown Datastore minor category "${minor}" (major "${major}"): add it to MINOR_TABLE`);
  if (e.major !== major) throw new UnknownCategoryError(`minor "${minor}" is under major "${major}", expected "${e.major}"`);
  return e;
}

// ── Choosing a file for each month ───────────────────────────────────────────

export interface Coverage {
  resource: Resource;
  months: string[];
}

/** For each month, every resource that covers it, newest first. */
export function candidatesByMonth(cov: Coverage[]): Map<string, Resource[]> {
  const m = new Map<string, Resource[]>();
  const sorted = [...cov].sort((a, b) => (a.resource.updatedAt < b.resource.updatedAt ? 1 : -1));
  for (const c of sorted) for (const month of c.months) (m.get(month) ?? m.set(month, []).get(month)!).push(c.resource);
  return new Map([...m].sort(([a], [b]) => (a < b ? -1 : 1)));
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};

/** Neighbouring months within `window` of `month` that are in `totals`. */
function neighbours(month: string, totals: Map<string, number>, window = 3): number[] {
  const [y, mo] = month.split("-").map(Number);
  const idx = y * 12 + mo - 1;
  const out: number[] = [];
  for (let d = -window; d <= window; d++) {
    if (d === 0) continue;
    const i = idx + d;
    const k = `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}`;
    const v = totals.get(k);
    if (v !== undefined) out.push(v);
  }
  return out;
}

export interface MonthChoice {
  month: string;
  resource: Resource;
  total: number;
  /** Newer files that covered this month but whose column was a stub. */
  rejectedStubs: { id: string; total: number; neighbourMedian: number }[];
}

/**
 * Picks the newest file for each month, unless that file's London-wide total
 * for the month is below half the median of its neighbouring months: then the
 * next file that has the month in full wins. If no file has it in full, fail.
 * `totals` holds each downloaded file's month totals.
 */
export function chooseMonths(
  cands: Map<string, Resource[]>,
  totals: Map<string, Map<string, number>>,
): MonthChoice[] {
  // Baseline totals: newest file per month, used for the neighbour medians.
  const base = new Map<string, number>();
  for (const [m, rs] of cands) {
    const t = totals.get(rs[0].id)?.get(m);
    if (t !== undefined) base.set(m, t);
  }
  const out: MonthChoice[] = [];
  for (const [m, rs] of cands) {
    const med = median(neighbours(m, base));
    const rejected: MonthChoice["rejectedStubs"] = [];
    let chosen: MonthChoice | null = null;
    for (const r of rs) {
      const t = totals.get(r.id)?.get(m);
      if (t === undefined) continue; // not downloaded
      if (Number.isFinite(med) && t < 0.5 * med) {
        rejected.push({ id: r.id, total: t, neighbourMedian: med });
        continue;
      }
      chosen = { month: m, resource: r, total: t, rejectedStubs: rejected };
      break;
    }
    if (!chosen) {
      throw new Error(`month ${m}: every downloaded file is a stub (${rejected.map((x) => `${x.id}=${x.total}`).join(", ")}; neighbour median ${med})`);
    }
    out.push(chosen);
  }
  return out;
}
