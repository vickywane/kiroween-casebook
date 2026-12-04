"use client";

import { Scale } from "lucide-react";
import { isAcquitted } from "@/lib/theme";

/**
 * VerdictBadge — always visible on historic case cards.
 * Guilty: crimson outline, mono caps ("VERDICT: GUILTY").
 * Not guilty: neutral ink treatment and the word "Acquitted", so an acquitted
 * person never reads as a perpetrator.
 */
export function VerdictBadge({ verdict }: { verdict: string }) {
  const acquitted = isAcquitted(verdict);
  const color = acquitted
    ? "var(--theme-hist-ink, var(--cb-ink))" // neutral; no dramatic colour
    : "var(--cb-crimson)";
  return (
    <span
      className="cb-mono inline-flex items-center gap-1.5 border px-2 py-1 text-[12px] uppercase tracking-[0.1em]"
      style={{ color, borderColor: color }}
      data-verdict-treatment={acquitted ? "acquitted" : "guilty"}
    >
      <Scale className="h-3 w-3" />
      {acquitted ? "Acquitted" : `Verdict: ${verdict}`}
    </span>
  );
}
