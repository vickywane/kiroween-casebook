/**
 * Pure matching of Digital Panopticon Judges' Reports to Old Bailey trials.
 * No fuzzy matching: names are only normalised (case, punctuation, Mc/Mac,
 * aliases). Each link records how it was made.
 *
 *   exact_date_surname           trial_date == trial session date, surname matches a named defendant
 *   exact_date_surname_given     as above, several trials shared the surname and the given name picked one
 *   session_date_surname         trial_date falls inside a session (up to 21 days after it opened)
 *   session_date_surname_given   as above, with the given-name tie-break
 *
 * Every link needs the surname and a compatible given name on the same pair
 * of names (petition name or alias against defendant name or alias). A
 * surname match whose given name differs is left unlinked as
 * "given_name_differs": it is usually a relative, a co-defendant or the victim.
 *
 * Only convicted defendants are named in historical_trials, and petitions are
 * about convicted people, so unnamed defendants are never candidates.
 */

export const LICENCE = "CC BY 4.0";
export const ATTRIBUTION =
  "Digital Panopticon, Judges' Reports on Criminals convicted at the Old Bailey, 1784-1827 (University of Sheffield, 2018, doi:10.15131/shef.data.5712118.v1). Licensed CC BY 4.0. Original records: The National Archives, HO 47.";

export function normName(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\bm(a?c)\s*(?=[a-z])/g, "mac")
    .replace(/[^a-z ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export interface PetitionKey {
  dp_id: string;
  given: string;
  surname: string;
  aliases: string;
  trial_date: string;
}

export interface TrialPeople {
  trial_id: string;
  date: string;
  people: { role: string; name: string | null; aliases: string[] }[];
}

export interface Match {
  trial_id: string | null;
  method: string;
  note: string | null;
}

/** A name as a comparable pair. A surname-only alias takes the person's own given name. */
interface FullName { given: string; surname: string }

function fullName(s: string, ownGiven: string): FullName | null {
  const parts = normName(s).split(" ").filter(Boolean);
  if (parts.length === 0) return null;
  return { given: parts.length > 1 ? parts[0] : ownGiven, surname: parts.at(-1)! };
}

/** The petition's name and every alias, each as given + surname. */
function petitionNames(p: PetitionKey): FullName[] {
  const given = normName(p.given).split(" ")[0] ?? "";
  const out = [fullName(`${p.given} ${p.surname}`, given)];
  for (const a of p.aliases.split(/[;,/]| or | alias | otherwise /i)) out.push(fullName(a, given));
  return out.filter((n): n is FullName => !!n && !!n.surname);
}

/** Each named defendant's name and aliases (aliases are often a surname only). */
function defendantNames(t: TrialPeople): FullName[][] {
  return t.people
    .filter((x) => x.role === "defendant" && x.name)
    .map((x) => {
      const own = fullName(x.name!, "");
      if (!own) return [];
      return [own, ...x.aliases.map((a) => fullName(a, own.given)).filter((n): n is FullName => !!n)];
    });
}

/**
 * Spellings of one given name that clerks used interchangeably. Anything not
 * listed must be within a small edit distance ("Ann"/"Anne", "Kezia"/"Keziah").
 */
const GIVEN_VARIANTS = [
  ["lewis", "louis", "luigi", "luigo"],
  ["catherine", "katherine", "catharine", "katharine", "kath"],
  ["elizabeth", "eliza"],
  ["frederick", "fredrick", "frederic", "fredric"],
  ["eleanor", "elinor", "eleanour", "eleaner", "elianor"],
  ["johanna", "joanna", "johannah"],
  ["isabella", "isabel", "isabell"],
];
/** Close spellings that are different names, often of a different sex. */
const NOT_VARIANTS = new Set(["john|joan", "joan|john", "mary|mark", "mark|mary", "jane|jone", "jone|jane"]);

function editDistance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++)
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}

/** True when two given names can be the same person's. An empty given name never matches. */
export function sameGiven(a: string, b: string): boolean {
  if (!a || !b) return false;
  if (a === b) return true;
  if (NOT_VARIANTS.has(`${a}|${b}`)) return false;
  if (GIVEN_VARIANTS.some((g) => g.includes(a) && g.includes(b))) return true;
  if (a[0] !== b[0]) return false;
  return editDistance(a, b) <= (Math.min(a.length, b.length) <= 5 ? 1 : 2);
}

function pick(p: PetitionKey, trials: TrialPeople[], base: string): Match | null {
  const mine = petitionNames(p);
  const surnames = new Set(mine.map((n) => n.surname));
  const defs = trials.map((t) => ({ t, names: defendantNames(t) }));
  const bySurname = defs.filter((d) => d.names.some((ns) => ns.some((n) => surnames.has(n.surname))));
  if (bySurname.length === 0) return null;
  // The same person: a surname and a compatible given name on one pair of names.
  const byName = bySurname.filter((d) =>
    d.names.some((ns) => ns.some((n) => mine.some((m) => m.surname === n.surname && sameGiven(m.given, n.given)))),
  );
  if (byName.length === 1) {
    return bySurname.length === 1
      ? { trial_id: byName[0].t.trial_id, method: base, note: null }
      : { trial_id: byName[0].t.trial_id, method: `${base}_given`, note: `${bySurname.length} trials matched the surname` };
  }
  if (byName.length > 1) return { trial_id: null, method: "ambiguous", note: `candidates: ${byName.map((d) => d.t.trial_id).join(", ")}` };
  return {
    trial_id: null,
    method: "given_name_differs",
    note: `surname matched ${bySurname.map((d) => `${d.t.trial_id} (${d.names.map((ns) => `${ns[0].given} ${ns[0].surname}`).join(", ")})`).join("; ")}`,
  };
}

const DAY = 86_400_000;

/**
 * `byDate` maps a session's date to its trials. Exact date first; then, as a
 * second labelled method, the session that opened up to 21 days before.
 */
export function matchPetition(p: PetitionKey, byDate: Map<string, TrialPeople[]>, sessionDates: string[]): Match {
  if (!p.trial_date) return { trial_id: null, method: "no_trial_date", note: null };
  const decided = (m: Match | null) => !!m && (m.trial_id !== null || m.method === "ambiguous");
  const exactTrials = byDate.get(p.trial_date);
  const exact = exactTrials ? pick(p, exactTrials, "exact_date_surname") : null;
  if (decided(exact)) return exact!;
  const t = Date.parse(p.trial_date);
  const session = [...sessionDates].reverse().find((d) => d < p.trial_date && t - Date.parse(d) <= 21 * DAY);
  const near = session ? pick(p, byDate.get(session)!, "session_date_surname") : null;
  if (decided(near)) return near!;
  if (exact || near) return (exact ?? near)!;
  return { trial_id: null, method: "unmatched", note: exactTrials ? "no named defendant with this surname on that date" : "no session on or just before this date" };
}
