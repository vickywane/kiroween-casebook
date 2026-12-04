/**
 * Pure parser for Old Bailey Online TEI-XML (one session file in, one record
 * per criminal charge and one record per trial out). No I/O, so it can be
 * unit tested.
 *
 * A "charge" is one defendant + one offence + one verdict, taken from the
 * `criminalCharge` joins in the XML. One record per charge keeps the verdict
 * rule honest: a trial where one defendant was acquitted and another convicted
 * yields two records with two different verdicts.
 *
 * A "trial" keeps the whole proceedings: every paragraph of the transcript,
 * everyone named in it, and every place. Nothing is shortened.
 */

export const LICENCE = "CC BY-NC 4.0";
export const ATTRIBUTION =
  "Old Bailey Proceedings Online (oldbaileyonline.org), Digital Humanities Institute, University of Sheffield. Licensed CC BY-NC 4.0, non-commercial use only.";

export interface ParsedCharge {
  /** Charge id, unique across all sessions, e.g. t17800628-1-off1-c58. */
  id: string;
  trial_id: string;
  /** YYYY-MM-DD */
  date: string;
  year: number;
  /** Display category that matches the map icons: Theft, Robbery, Murder… */
  offence_category: string;
  offence_sub: string;
  verdict: string;
  verdict_category: string;
  verdict_subcategory: string | null;
  /** The verdict exactly as the court recorded it, e.g. "GUILTY, Of stealing, but not privately". */
  verdict_text: string;
  /** Plain text sentence, or null when none is recorded. */
  punishment: string | null;
  punishment_category: string | null;
  punishment_subcategory: string | null;
  defendant_name: string | null;
  defendant_gender: string | null;
  defendant_age: string | null;
  defendant_occupation: string | null;
  victim_name: string | null;
  /** When the crime happened, as the indictment words it ("10th of January"). */
  crime_date: string | null;
  /** The crime location as written in the transcript, or null. */
  place_raw: string | null;
  /** The offence as the indictment words it, plain text, in full. */
  offence_text: string;
  is_violent: boolean;
}

export type PersonRole = "defendant" | "victim" | "witness" | "juror" | "judiciary" | "person";

export interface TrialPerson {
  id: string;
  role: PersonRole;
  /**
   * Null for a defendant who was not convicted on any charge: an acquitted
   * person never appears as a perpetrator in structured data.
   */
  name: string | null;
  gender: string | null;
  age: string | null;
  occupation: string | null;
  aliases: string[];
}

export interface TrialPlace {
  name: string;
  /** crimeLocation, defendantHome, … as tagged in the XML, or null. */
  type: string | null;
}

export interface ParsedTrial {
  trial_id: string;
  /** YYYY-MM-DD */
  date: string;
  year: number;
  /** e.g. "John Bryant, Jonathan Darlington: grand larceny, 14 January 1784" */
  case_name: string;
  /** Every paragraph of the proceedings, plain text, in order. */
  paragraphs: string[];
  people: TrialPerson[];
  places: TrialPlace[];
  word_count: number;
}

export interface ParseResult {
  charges: ParsedCharge[];
  trials: ParsedTrial[];
  /** Why records were left out, with counts. */
  skipped: Record<string, number>;
}

// ── Small XML helpers (the TEI here is regular but mixed-content) ─────────────

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

export function plain(xml: string): string {
  return xml
    .replace(/<[^>]+>/g, " ")
    .replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, e: string) => {
      if (e[0] === "#") {
        const code = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return Number.isFinite(code) ? String.fromCodePoint(code) : m;
      }
      return ENTITIES[e.toLowerCase()] ?? m;
    })
    .replace(/\s+/g, " ")
    .replace(/\s+([.,;:!?])/g, "$1")
    .trim();
}

function attrs(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of tag.matchAll(/([\w:-]+)="([^"]*)"/g)) out[m[1]] = m[2];
  return out;
}

interface Rs {
  id: string;
  type: string;
  inner: string;
}

/** All <rs> elements, with nesting handled (an offence can contain occupation <rs>). */
function extractRs(xml: string): Rs[] {
  const out: Rs[] = [];
  const stack: { id: string; type: string; start: number }[] = [];
  for (const m of xml.matchAll(/<rs\b[^>]*>|<\/rs>/g)) {
    if (m[0] === "</rs>") {
      const open = stack.pop();
      if (open) out.push({ id: open.id, type: open.type, inner: xml.slice(open.start, m.index) });
    } else {
      const a = attrs(m[0]);
      stack.push({ id: a.id ?? "", type: a.type ?? "", start: (m.index ?? 0) + m[0].length });
    }
  }
  return out;
}

// ── Category mapping ──────────────────────────────────────────────────────────

const VIOLENT = new Set(["Murder", "Homicide", "Assault", "Robbery"]);


export function displayCategory(category: string, sub: string): string {
  switch (sub) {
    case "burglary":
    case "housebreaking":
      return "Burglary";
    case "robbery":
    case "highwayRobbery":
    case "extortion":
      return "Robbery";
    case "murder":
      return "Murder";
    case "manslaughter":
      return "Homicide";
    case "wounding":
    case "assault":
    case "assaultWithIntent":
      return "Assault";
    case "riot":
      return "Riot";
    case "arson":
      return "Arson";
    case "forgery":
    case "fraud":
    case "embezzlement":
    case "bankrupcy":
      return "Fraud";
    case "receiving":
      return "Receiving";
    case "coiningOffences":
      return "Coining";
  }
  if (category === "theft") return "Theft";
  if (category === "violentTheft") return "Robbery";
  if (category === "deception") return "Fraud";
  return "Other";
}

function titleCase(s: string): string {
  return s
    .toLowerCase()
    .replace(/(^|[\s'-])([a-z])/g, (_, p: string, c: string) => p + c.toUpperCase());
}

function verdictLabel(category: string, text: string): string {
  if (category === "guilty") return "Guilty";
  if (category === "notGuilty") return "Not guilty";
  const t = plain(text).replace(/[.,]+$/, "");
  return t ? t.charAt(0).toUpperCase() + t.slice(1).toLowerCase() : "Special verdict";
}

/** Plain text of an <rs> body without its <interp> markers. */
function rsText(inner: string): string {
  return plain(inner.replace(/<interp[^>]*\/>/g, ""));
}

/** "grandLarceny" → "grand larceny" */
export function subLabel(sub: string): string {
  return sub.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

const ROLES: Record<string, PersonRole> = {
  defendantName: "defendant",
  victimName: "victim",
  witnessName: "witness",
  jurorName: "juror",
  judiciaryName: "judiciary",
};

/**
 * "John Bryant, Jonathan Darlington: grand larceny, 14 January 1784".
 * Only convicted defendants are named; otherwise the offence and date alone.
 */
export function caseName(convicted: string[], subs: string[], date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  const when = `${d} ${MONTHS[m - 1]} ${y}`;
  const what = [...new Set(subs.map(subLabel))].join("; ") || "trial";
  const names = [...new Set(convicted)];
  return names.length ? `${names.join(", ")}: ${what}, ${when}` : `${what.charAt(0).toUpperCase()}${what.slice(1)}, ${when}`;
}

// ── Parser ────────────────────────────────────────────────────────────────────

const TRIAL_RE = /<div1 type="trialAccount" id="([^"]+)">([\s\S]*?)<\/div1>/g;

export function parseSession(xml: string): ParseResult {
  const charges: ParsedCharge[] = [];
  const trials: ParsedTrial[] = [];
  const skipped: Record<string, number> = {};
  const skip = (why: string) => (skipped[why] = (skipped[why] ?? 0) + 1);

  for (const t of xml.matchAll(TRIAL_RE)) {
    const trialId = t[1];
    const body = t[2];

    const dateRaw = /type="date" value="(\d{8})"/.exec(body)?.[1];
    if (!dateRaw) {
      skip("no date");
      continue;
    }
    const date = `${dateRaw.slice(0, 4)}-${dateRaw.slice(4, 6)}-${dateRaw.slice(6, 8)}`;

    // interp values by element id
    const interp = new Map<string, Record<string, string>>();
    for (const m of body.matchAll(/<interp\b[^>]*\/>/g)) {
      const a = attrs(m[0]);
      if (!a.inst || !a.type) continue;
      const rec = interp.get(a.inst) ?? {};
      rec[a.type] = a.value ?? "";
      interp.set(a.inst, rec);
    }

    // joins
    const joins: { result: string; targets: string[] }[] = [];
    for (const m of body.matchAll(/<join\b[^>]*\/>/g)) {
      const a = attrs(m[0]);
      if (a.result && a.targets) joins.push({ result: a.result, targets: a.targets.split(/\s+/) });
    }

    const rs = extractRs(body);
    const rsById = new Map(rs.map((r) => [r.id, r]));
    const offences = new Map(rs.filter((r) => r.type === "offenceDescription").map((r) => [r.id, r]));
    const verdicts = new Map(rs.filter((r) => r.type === "verdictDescription").map((r) => [r.id, r]));
    const punishments = new Map(rs.filter((r) => r.type === "punishmentDescription").map((r) => [r.id, r]));
    const linked = (result: string, from: string): string[] =>
      joins
        .filter((j) => j.result === result && j.targets[0] === from)
        .map((j) => rsById.get(j.targets[1]))
        .filter((r): r is Rs => !!r)
        .map((r) => rsText(r.inner))
        .filter(Boolean);

    // everyone named, in order of appearance
    const people: TrialPerson[] = [];
    const persons = new Map<string, string>();
    for (const m of body.matchAll(/<persName\b([^>]*)>/g)) {
      const a = attrs(m[1]);
      if (!a.id || people.some((p) => p.id === a.id)) continue;
      const i = interp.get(a.id) ?? {};
      const raw = [i.given, i.surname].filter(Boolean).join(" ").trim();
      const name = raw ? titleCase(raw) : null;
      if (name) persons.set(a.id, name);
      people.push({
        id: a.id,
        role: ROLES[a.type ?? ""] ?? "person",
        name,
        gender: i.gender || null,
        age: i.age || null,
        occupation: linked("persNameOccupation", a.id)[0] ?? null,
        aliases: linked("nameAlias", a.id),
      });
    }

    // every tagged place; crime locations also by id for the map
    const places = new Map<string, string>();
    const allPlaces: TrialPlace[] = [];
    for (const m of body.matchAll(/<placeName\b([^>]*)>/g)) {
      const a = attrs(m[1]);
      const i = a.id ? interp.get(a.id) : undefined;
      const name = i?.placeName;
      if (!name) continue;
      if (!allPlaces.some((p) => p.name === name && p.type === (i.type ?? null))) {
        allPlaces.push({ name, type: i.type ?? null });
      }
      if (i.type === "crimeLocation") places.set(a.id, name);
    }
    const anyPlace = [...places.values()][0] ?? null;

    // The whole proceedings, paragraph by paragraph.
    let paragraphs = [...body.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/g)].map((p) => plain(p[1])).filter(Boolean);
    if (paragraphs.length === 0) paragraphs = [plain(body)].filter(Boolean);

    // Defendant ids differ by era (t17840114-7-defend135, def1-148-18800112),
    // so find the defendant by the role on its <persName>.
    const defendantIds = new Set(people.filter((p) => p.role === "defendant").map((p) => p.id));
    const defendantOf = (targets: string[]) =>
      targets.find((x) => defendantIds.has(x)) ?? targets.find((x) => /-defend\d+$/.test(x));
    const subcat = (v: string | undefined) => (v && v !== "no_subcategory" ? v : null);

    const trialCharges: ParsedCharge[] = [];
    const chargeJoins = joins.filter((j) => j.result === "criminalCharge");
    if (chargeJoins.length === 0) skip("no criminalCharge join");

    for (const [n, cj] of chargeJoins.entries()) {
      const defId = defendantOf(cj.targets);
      const offId = cj.targets.find((x) => offences.has(x));
      const verId = cj.targets.find((x) => verdicts.has(x));
      if (!offId || !verId) {
        skip("charge without offence or verdict");
        continue;
      }
      const off = offences.get(offId)!;
      const offI = interp.get(offId) ?? {};
      const cat = offI.offenceCategory ?? "miscellaneous";
      const sub = offI.offenceSubcategory ?? "other";

      const ver = verdicts.get(verId)!;
      const verI = interp.get(verId) ?? {};
      const verCat = verI.verdictCategory ?? "miscVerdict";
      const verdictText = rsText(ver.inner);
      const verdict = verdictLabel(verCat, ver.inner.replace(/<interp[^>]*\/>/g, ""));
      if (!verdict) {
        skip("no verdict");
        continue;
      }

      const display = displayCategory(cat, sub);

      // punishment joined to this defendant
      let punishment: string | null = null;
      let punI: Record<string, string> = {};
      if (defId) {
        const pj = joins.find((j) => j.result === "defendantPunishment" && j.targets[0] === defId);
        const pr = pj ? punishments.get(pj.targets[1]) : undefined;
        if (pr) {
          punishment = rsText(pr.inner).replace(/[.,]+$/, "") || null;
          punI = interp.get(pr.id) ?? {};
        }
      }

      // location joined to this offence, else any crime location in the trial
      const pl = joins.find((j) => j.result === "offencePlace" && j.targets[0] === offId);
      const place = (pl && places.get(pl.targets[1])) || anyPlace;

      const vj = joins.find((j) => j.result === "offenceVictim" && j.targets[0] === offId);
      const victim = vj ? persons.get(vj.targets[1]) ?? null : null;

      // Names only for a conviction. An acquitted person never appears as a perpetrator.
      const defendant = verCat === "guilty" && defId ? persons.get(defId) ?? null : null;
      const defPerson = defId ? people.find((p) => p.id === defId) : undefined;

      trialCharges.push({
        id: `${trialId}-ch${n + 1}`,
        trial_id: trialId,
        date,
        year: Number(dateRaw.slice(0, 4)),
        offence_category: display,
        offence_sub: sub,
        verdict,
        verdict_category: verCat,
        verdict_subcategory: subcat(verI.verdictSubcategory),
        verdict_text: verdictText || verdict,
        punishment,
        punishment_category: punI.punishmentCategory || null,
        punishment_subcategory: subcat(punI.punishmentSubcategory),
        defendant_name: defendant,
        defendant_gender: defPerson?.gender ?? null,
        defendant_age: defPerson?.age ?? null,
        defendant_occupation: defPerson?.occupation ?? null,
        victim_name: victim,
        crime_date: linked("offenceCrimeDate", offId)[0] ?? null,
        place_raw: place,
        offence_text: rsText(off.inner),
        is_violent: VIOLENT.has(display),
      });
    }
    charges.push(...trialCharges);

    // A defendant is named only if convicted on at least one charge.
    const convictedIds = new Set(
      chargeJoins
        .filter((cj) => cj.targets.some((x) => interp.get(x)?.verdictCategory === "guilty"))
        .map((cj) => defendantOf(cj.targets))
        .filter((x): x is string => !!x),
    );
    for (const p of people) {
      if (p.role === "defendant" && !convictedIds.has(p.id)) p.name = null;
    }

    trials.push({
      trial_id: trialId,
      date,
      year: Number(dateRaw.slice(0, 4)),
      case_name: caseName(
        trialCharges.map((c) => c.defendant_name).filter((x): x is string => !!x),
        trialCharges.map((c) => c.offence_sub),
        date,
      ),
      paragraphs,
      people,
      places: allPlaces,
      word_count: paragraphs.reduce((s, p) => s + p.split(" ").length, 0),
    });
  }
  return { charges, trials, skipped };
}
