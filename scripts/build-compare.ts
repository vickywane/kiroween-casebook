/**
 * Precompute the Compare screen: for each street, Old Bailey trials by decade
 * and by group, beside the last year of police.uk counts, within the street
 * and within one mile of it. Pure functions, no I/O.
 *
 * "Street" scope matches on the street name (Old Bailey "Fleet-street" and
 * police.uk "On or near Fleet Street" share the key "fleet street"), and only
 * within a mile of the street's centre: police.uk covers all of London, and
 * there are dozens of "High Street"s.
 * "Mile" scope counts everything within 1609 m of the street's centre.
 *
 * Streets come from Old Bailey (the screen compares a historic street), so a
 * street needs Old Bailey trials to get a page. A grid index keeps the radius
 * search fast with London-wide police data.
 */
import { GROUPS, groupOfPolice, streetKey, type OffenceGroup } from "../src/lib/offence-groups";
import { metresBetween } from "../src/lib/geo";

export interface CaseRow {
  street_key: string;
  location_label: string;
  geocode_confidence: string;
  year: number;
  offence_group: string;
  lat: number;
  lon: number;
}

export interface PoliceRow {
  category: string;
  lat: number;
  lon: number;
  location_name: string | null;
  count: number;
  month: string;
}

export type GroupCounts = Partial<Record<OffenceGroup, number>>;

export interface ScopeFigures {
  /** decade (e.g. 1780) → trials by group */
  decades: Record<string, GroupCounts>;
  old_total: number;
  new_groups: GroupCounts;
  new_total: number;
}

export interface StreetCompare {
  key: string;
  name: string;
  lat: number;
  lon: number;
  months: string[];
  street: ScopeFigures;
  mile: ScopeFigures;
}

const MILE = 1609.344;
/** A street needs this many street-level trials before it gets a Compare page. */
export const MIN_STREET_TRIALS = 5;
/** "Now" is the latest 12 months of police.uk data. */
export const NOW_MONTHS = 12;

function add(g: GroupCounts, k: OffenceGroup, n: number) {
  g[k] = (g[k] ?? 0) + n;
}

function emptyScope(): ScopeFigures {
  return { decades: {}, old_total: 0, new_groups: {}, new_total: 0 };
}

/** ~0.02° cells (about 2.2 km × 1.4 km in London): a mile radius touches at most 3×3 of them. */
class Grid<T extends { lat: number; lon: number }> {
  private cells = new Map<string, T[]>();
  private key = (lat: number, lon: number) => `${Math.floor(lat / 0.02)}:${Math.floor(lon / 0.02)}`;
  constructor(items: T[]) {
    for (const it of items) {
      const k = this.key(it.lat, it.lon);
      (this.cells.get(k) ?? this.cells.set(k, []).get(k)!).push(it);
    }
  }
  *near(lat: number, lon: number, radius: number): Generator<T> {
    const cy = Math.floor(lat / 0.02);
    const cx = Math.floor(lon / 0.02);
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -2; dx <= 2; dx++)
        for (const it of this.cells.get(`${cy + dy}:${cx + dx}`) ?? [])
          if (metresBetween([lat, lon], [it.lat, it.lon]) <= radius) yield it;
  }
}

export function buildCompare(cases: CaseRow[], policeAll: PoliceRow[]): StreetCompare[] {
  const allMonths = [...new Set(policeAll.map((p) => p.month))].sort();
  const months = allMonths.slice(-NOW_MONTHS);
  const keep = new Set(months);
  const police = policeAll.filter((p) => keep.has(p.month)).map((p) => ({ ...p, key: p.location_name ? streetKey(p.location_name) : "" }));
  const policeGrid = new Grid(police);
  const caseGrid = new Grid(cases);

  const casesByKey = new Map<string, CaseRow[]>();
  for (const c of cases) (casesByKey.get(c.street_key) ?? casesByKey.set(c.street_key, []).get(c.street_key)!).push(c);

  const out: StreetCompare[] = [];
  for (const [key, own] of casesByKey) {
    const placed = own.filter((c) => c.geocode_confidence === "street");
    if (placed.length < MIN_STREET_TRIALS) continue;
    // Centre: police.uk points of this street near the trials, else the trials themselves.
    const tLat = placed.reduce((s, c) => s + c.lat, 0) / placed.length;
    const tLon = placed.reduce((s, c) => s + c.lon, 0) / placed.length;
    const pol = [...policeGrid.near(tLat, tLon, MILE)].filter((p) => p.key === key);
    const pts = pol.length ? pol : placed;
    const lat = pts.reduce((s, p) => s + p.lat, 0) / pts.length;
    const lon = pts.reduce((s, p) => s + p.lon, 0) / pts.length;

    const street = emptyScope();
    const mile = emptyScope();
    for (const c of own) {
      const decade = String(Math.floor(c.year / 10) * 10);
      add((street.decades[decade] ??= {}), c.offence_group as OffenceGroup, 1);
      street.old_total++;
    }
    for (const c of caseGrid.near(lat, lon, MILE)) {
      const decade = String(Math.floor(c.year / 10) * 10);
      add((mile.decades[decade] ??= {}), c.offence_group as OffenceGroup, 1);
      mile.old_total++;
    }
    for (const p of policeGrid.near(lat, lon, MILE)) {
      const g = groupOfPolice(p.category);
      add(mile.new_groups, g, p.count);
      mile.new_total += p.count;
      if (p.key === key) {
        add(street.new_groups, g, p.count);
        street.new_total += p.count;
      }
    }
    out.push({ key, name: own[0].location_label, lat, lon, months, street, mile });
  }
  return out;
}

export { GROUPS };
