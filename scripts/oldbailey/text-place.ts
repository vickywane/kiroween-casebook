/**
 * Place phrases from the indictment wording, for trials after about 1834,
 * when the XML stops marking crime locations. Pure, no I/O.
 *
 * Only the indictment (offence_text) is read, never witness testimony: "I
 * live at …" is usually a home, not where the crime happened. Two shapes:
 *
 *   street  "… in Fleet-street …", "… at No. 4, Shoe-lane …"
 *   parish  "… at St. Margaret, Westminster …", "… in the parish of St. Giles …", "… at Christchurch, …"
 *
 * The geocoder decides the final confidence, capped at "street": a phrase in
 * the indictment names a street or parish, never a door.
 */

const STREET_WORDS = "street|lane|road|square|place|row|court|yard|hill|alley|walk|terrace|gardens|buildings|passage|rents|bridge|market";
const STREET_RE = new RegExp(
  String.raw`\b(?:in|at|of|near)\s+(?:No\.\s*\d+[a-z]?,?\s+)?(?:the\s+)?((?:St\.?\s+|Saint\s+)?[A-Z][a-z']+(?:[\s-][A-Z][a-z']+){0,2}[\s-](?:${STREET_WORDS}))\b`,
);
const PARISH_RE = /\b(?:in the parish of|at)\s+((?:St\.?\s+|Saint\s+)[A-Z][a-z']+(?:\s+(?:the\s+)?[A-Z][a-z']+){0,3}(?:,\s+(?:Westminster|Middlesex|Surrey|Southwark|Kent|Essex))?|(?:the parish of\s+)?[A-Z][a-z]+(?:church|ington|ney|wark|ham|ton|well|wich|field|fields|minster|gate|ford|by|ey))(?=[,;.]|\s+(?:on|about|and|in|with|by)\b)/;

/** Capitalised words that start a phrase but are never a place. */
const NOT_PLACES = new Set([
  "January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December",
  "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday", "Bank", "Old", "Her", "His", "Majesty",
  "Queen", "King", "Company", "Governor", "Lady", "Sir", "Mr", "Mrs", "Miss",
]);

export interface TextPlace {
  phrase: string;
  kind: "street" | "parish";
}

/**
 * Saints with several London parishes. "at St. George" alone could be
 * Bloomsbury, Hanover Square, Southwark or in the East, so it is only used
 * with the district that follows it ("at St. George, Bloomsbury").
 */
const SHARED_SAINTS = new Set([
  "George", "George's", "Mary", "Paul", "Paul's", "John", "John's", "James", "James's", "Luke", "Luke's", "Michael",
  "Andrew", "Andrew's", "Ann", "Ann's", "Anne", "Leonard", "Leonard's", "Matthew", "Peter", "Margaret", "Giles",
  "Giles's", "Dunstan", "Dunstan's", "Olave", "Botolph", "Martin", "Martin's", "Mildred", "Catherine", "Saviour's",
  "Clement", "Clement's", "Thomas", "Thomas's", "Bride", "Bridget", "Edmund", "Mark", "Stephen", "Lawrence", "Magnus",
]);

/** Longer names that are still shared by several parishes. */
const SHARED_PARISHES = /^(?:(?:St\.?|Saint)\s+(?:George the Martyr|Mary Magdalen(?:e)?|Mary Cole|Giles in the Fields)|Christ ?church)$/;

/** "…, Newington", "…, alias St. Bride, London", "… in the East": the district after a saint's name. */
const DISTRICT_RE = /^(?:,?\s+(?:the\s+)?(?:Martyr|Virgin|Without|Within|in the East|in the Fields|the Great|the Less))*(?:,\s+(?:alias\s+|otherwise\s+)?((?:St\.?\s+)?[A-Z][a-z'-]+(?:[\s-](?:[A-Z][a-z'-]+|square|green|street|hill))*))?/;

/** Courts and earlier convictions are named in indictments too, but they are not where this crime happened. */
const NOT_THIS_CRIME = /\b(convict|sentenced|imprisoned|tried|Police-?court|Sessions)/i;

export function placeFromIndictment(offenceText: string): TextPlace | null {
  const text = offenceText.replace(/\s+/g, " ");
  const before = (i: number) => text.slice(Math.max(0, i - 60), i);

  const s = STREET_RE.exec(text);
  if (s && !NOT_PLACES.has(s[1].split(/[\s-]/)[0]) && !NOT_THIS_CRIME.test(before(s.index) + s[0])) {
    return { phrase: s[1].trim(), kind: "street" };
  }
  const p = PARISH_RE.exec(text);
  if (!p || NOT_THIS_CRIME.test(before(p.index))) return null;
  let phrase = p[1].replace(/^the parish of\s+/i, "").trim();
  if (NOT_PLACES.has(phrase.split(/\s/)[0])) return null;
  const head = phrase.replace(/,.*$/, "");
  const saint = /^(?:St\.?|Saint)\s+([A-Z][a-z]+)(?:'s?|s')?$/.exec(head)?.[1];
  const shared = (saint && SHARED_SAINTS.has(saint)) || SHARED_PARISHES.test(head);
  if (shared && !phrase.includes(",")) {
    // Take the district that follows; without one the parish is ambiguous.
    const rest = text.slice(p.index + p[0].length);
    const d = DISTRICT_RE.exec(rest);
    const qualifier = rest.slice(0, d?.[0].length ?? 0).replace(/^,\s*/, "");
    if (!d?.[1] || /^(Middlesex|Surrey|London|Kent|Essex)$/.test(d[1])) return null;
    phrase = `${phrase}${qualifier.startsWith(",") || !qualifier ? "" : ", "}${qualifier}`.replace(/\s+,/g, ",");
  }
  return { phrase, kind: "parish" };
}
