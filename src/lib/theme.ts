/** Pure helpers for the historical "casebook" theme (case-atmosphere spec). */

/** The map treatment (NLS overlay, vignette, credit) applies only when just the historical layer is on. */
export function mapTreatmentActive(historicalOn: boolean, recentOn: boolean): boolean {
  return historicalOn && !recentOn;
}

/** True when the verdict is "Not guilty" (case and surrounding whitespace ignored). */
export function isAcquitted(verdict: string): boolean {
  return verdict.trim().toLowerCase() === "not guilty";
}

/** Reviewed microcopy used inside .theme-historical: at most 8 words each, no banned words. */
export const HISTORICAL_MICROCOPY = {
  caseFileLabel: "From the case file",
  nlsCredit: "Map: National Library of Scotland",
} as const;

export { isOlderThanHundredYears } from "./hundred-year-rule";
