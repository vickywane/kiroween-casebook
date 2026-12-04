/** Shapes returned by /api/area/{cell}. Shared by server and client. */

export interface AreaStreet {
  category: string;
  lat: number;
  lon: number;
  /** police.uk anonymised location, e.g. "On or near Fleet Street". */
  name: string;
  /** Crimes recorded on this street point. */
  count: number;
  neighbourhood: string | null;
  force: string;
}

export interface AreaTotal {
  neighbourhood: string;
  name: string;
  category: string;
  count: number;
}

/** One Old Bailey charge (one defendant, one offence, one verdict). */
export interface AreaCase {
  id: string;
  trial_id: string;
  /** YYYY-MM-DD */
  date: string;
  year: number;
  offence_category: string;
  offence_group: string;
  offence_sub: string;
  /** The offence as the indictment words it, in full. */
  offence_text: string;
  /** e.g. "John Bryant, Jonathan Darlington: grand larceny, 14 January 1784" */
  case_name: string;
  crime_date: string | null;
  verdict: string;
  verdict_category: string;
  verdict_subcategory: string | null;
  /** The verdict exactly as the court recorded it. */
  verdict_text: string;
  punishment: string | null;
  punishment_category: string | null;
  punishment_subcategory: string | null;
  /** Only for a guilty verdict, and only for cases over 100 years old. */
  defendant_name: string | null;
  defendant_gender: string | null;
  defendant_age: string | null;
  defendant_occupation: string | null;
  victim_name: string | null;
  location_raw: string;
  location_label: string;
  street_key: string;
  lat: number;
  lon: number;
  geocode_confidence: "exact" | "street" | "area";
  /** "text": the place was read from the indictment wording (trials after about 1834 have no place markup). */
  geocode_source: "policeuk" | "nominatim" | "text";
  summary: string;
  is_violent: boolean;
  source_url: string;
  licence: string;
}

export type TrialPersonRole = "defendant" | "victim" | "witness" | "juror" | "judiciary" | "person";

export interface TrialPerson {
  id: string;
  role: TrialPersonRole;
  /** Null for a defendant who was not convicted on any charge. */
  name: string | null;
  gender: string | null;
  age: string | null;
  occupation: string | null;
  aliases: string[];
}

/** The full proceedings of one Old Bailey trial, from GET /api/trial/{id}. */
export interface TrialResponse {
  trial_id: string;
  date: string;
  year: number;
  case_name: string;
  /** Every paragraph of the proceedings, in order, unshortened. */
  paragraphs: string[];
  people: TrialPerson[];
  places: { name: string; type: string | null }[];
  word_count: number;
  source_url: string;
  licence: string;
  /**
   * Digital Panopticon Judges' Reports linked to this trial (CC BY 4.0, a
   * different licence from the trial's). Each has its own National Archives
   * source_url and licence.
   */
  petitions: TrialPetition[];
}

export interface TrialPetition {
  dp_id: string;
  given?: string;
  surname?: string;
  aliases?: string;
  age?: string;
  court?: string;
  trial_date?: string;
  crime?: string;
  initial_sentence?: string;
  sentence_type?: string;
  sentence_commuted?: string;
  grounds_clemency?: string;
  recommendation?: string;
  recommendation_type?: string;
  additional_info?: string;
  doc_description?: string;
  doc_date?: string;
  doc_type?: string;
  tna_reference?: string;
  tna_discovery_id: string;
  /** How the report was linked to the trial (see scripts/petitions/match.ts). */
  match_method: string;
  source_url: string;
  licence: string;
}

export interface AreaResponse {
  cell: string;
  month: string;
  /** Every month in the current build, oldest first. */
  months: string[];
  /** Changes whenever a new build is loaded; used to drop stale client caches. */
  build: string;
  attribution: string;
  /** Credit line for the Old Bailey cases. */
  attribution_cases: string;
  streets: AreaStreet[];
  totals: AreaTotal[];
  /** Old Bailey cases in this square, most serious first, capped. */
  cases: AreaCase[];
  /** How many cases the square holds before the cap. */
  cases_total: number;
}

// ── Compare ──────────────────────────────────────────────────────────────────

export type GroupCounts = Partial<Record<string, number>>;

export interface CompareScope {
  /** decade (e.g. "1780") → trials by offence group */
  decades: Record<string, GroupCounts>;
  old_total: number;
  new_groups: GroupCounts;
  new_total: number;
}

/** Returned by /api/compare/{street}. */
export interface CompareResponse {
  key: string;
  name: string;
  lat: number;
  lon: number;
  /** Months of police.uk data counted as "now", oldest first. */
  months: string[];
  street: CompareScope;
  mile: CompareScope;
  attribution: string;
  attribution_cases: string;
}
