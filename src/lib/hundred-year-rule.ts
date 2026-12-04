/**
 * The 100-year rule, in one place (.kiro/steering/tone-and-data-rules.md).
 *
 * A case may carry a person's name only if it is more than 100 years old.
 * The steering file also allows names on a recent case that is concluded with
 * a verified source, but no source we use can prove a recent case concluded
 * (police.uk stops at "Awaiting court outcome"), so that exception is not in
 * code. Recent data is aggregate only.
 *
 * Used by the SQLite schema (scripts/lib/db.ts generates its CHECK from this
 * when the tables are created), the DynamoDB loader and the Kiro hook.
 */

/** Cases from this year onwards must not name anyone. */
export function namesBeforeYear(now: Date = new Date()): number {
  return now.getUTCFullYear() - 100;
}

/**
 * True iff the case year is strictly more than 100 years before `now`.
 * `now` is a calendar year or a Date (read in UTC).
 */
export function isOlderThanHundredYears(
  year: number,
  now: number | Date = new Date(),
): boolean {
  const nowYear = typeof now === "number" ? now : now.getUTCFullYear();
  return nowYear - year > 100;
}

export function mayShowNames(year: number, now: Date = new Date()): boolean {
  return isOlderThanHundredYears(year, now);
}
