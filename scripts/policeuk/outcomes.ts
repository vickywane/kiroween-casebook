/**
 * police.uk outcome wording → a small, stable set of groups. Shared by the
 * API path and the bulk archive path. Unknown wording fails the run.
 */

export const OUTCOME_GROUPS = [
  "no_suspect", "under_investigation", "unable_to_prosecute", "charged",
  "out_of_court", "other_organisation", "unavailable", "none",
] as const;
export type OutcomeGroup = (typeof OUTCOME_GROUPS)[number];

/**
 * Every police.uk outcome wording we have seen, with its group. Values marked
 * "added" were found in the 2023-10..2026-09 archive but were not in the
 * starting table; see docs/architecture.md. Anything else fails the run.
 */
export const OUTCOME_TABLE: Record<string, OutcomeGroup> = {
  "Investigation complete; no suspect identified": "no_suspect",
  "Under investigation": "under_investigation",
  "Unable to prosecute suspect": "unable_to_prosecute",
  "Formal action is not in the public interest": "unable_to_prosecute",
  "Further investigation is not in the public interest": "unable_to_prosecute",
  "Further action is not in the public interest": "unable_to_prosecute",
  "Suspect charged": "charged",
  "Suspect charged as part of another case": "charged",
  "Awaiting court outcome": "charged",
  "Local resolution": "out_of_court",
  "Offender given a caution": "out_of_court",
  "Offender given penalty notice": "out_of_court",
  // added: a police.uk out-of-court disposal for drugs possession
  "Offender given a drugs possession warning": "out_of_court",
  "Action to be taken by another organisation": "other_organisation",
  // added: police.uk publishes these when it has no current state to give
  "Status update unavailable": "unavailable",
  "Court result unavailable": "unavailable",
  "": "none",
};

export class UnknownValueError extends Error {}

export function outcomeGroup(value: string): OutcomeGroup {
  const g = OUTCOME_TABLE[value];
  if (!g) throw new UnknownValueError(`unknown police.uk outcome "${value}": add it to OUTCOME_TABLE with its exact wording`);
  return g;
}

export type OutcomeCounts = Record<OutcomeGroup, number>;
export const emptyOutcomes = (): OutcomeCounts =>
  Object.fromEntries(OUTCOME_GROUPS.map((g) => [g, 0])) as OutcomeCounts;


export const outcomeColumns = (o: OutcomeCounts) =>
  Object.fromEntries(OUTCOME_GROUPS.map((g) => [`outcome_${g}`, o[g]])) as Record<`outcome_${OutcomeGroup}`, number>;
