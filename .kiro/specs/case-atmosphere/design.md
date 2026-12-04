# Design Document

## Overview

This feature adds a "casebook" visual theme to historical content only. It is additive CSS and a small set of pure helper functions, not a rewrite: the existing components (`HistoricCasePanel`, `HistoricPopup`, `RecentCasePanel`, `RecentPopup`, `SherlockMap`) keep their current structure and gain a wrapper element and a handful of new classes/props. No new colour, font or radius is invented outside what the design system (Figma `Casebook` mode) defines; the historical theme variables below are the code-side mapping of that mode, kept separate from the existing `--cb-*` variables so recent content is structurally unable to inherit them.

## Architecture

```
app/globals.css
  :root                -> existing --cb-* (recent/default tone, unchanged)
  .theme-historical     -> new --theme-hist-* variables + rules (scoped)

components/
  HistoricThemeWrapper.tsx   (new) -> renders .theme-historical, used by:
    HistoricCasePanel.tsx    (edit) -> wraps its content, adds "From the case file" + ContentNote-before-violence
    MarkerPopup.tsx (HistoricPopup) (edit) -> wraps its content, adds Location_Confidence fact
  RecentCasePanel.tsx, MarkerPopup.tsx (RecentPopup)  -> unchanged tone, no wrapper (verified, not edited beyond existing)

  SherlockMap.tsx (edit) -> computes mapTreatmentActive, renders:
    - NLS tile overlay (new MapLibre raster source, toggled)
    - Vignette (new absolutely-positioned div, pointer-events: none)
    - NLS_Credit (new attribution-style line)

lib/
  theme.ts (new)        -> pure helpers: isHistoricalByAge, mapTreatmentActive, isAcquitted, microcopy constants
```

Data flow for the map treatment is a single derived boolean already available from existing state (`historicalOn`, `recentOn` in `SherlockMap.tsx`):

```
mapTreatmentActive = historicalOn && !recentOn
```

This boolean drives the NLS overlay, the vignette, and the NLS credit together, so they can never disagree with each other (Requirement 5).

The 100-year cutoff is centralised in `src/lib/hundred-year-rule.ts` (existing file) — this feature reuses it rather than duplicating the boundary; if that file does not yet export a reusable predicate, this feature adds one (`isOlderThanHundredYears(year, now)`), and the Case_Panel and pin logic call it instead of inlining `new Date().getFullYear() - year > 100`.

## Components and Interfaces

### `HistoricThemeWrapper` (new, `src/components/HistoricThemeWrapper.tsx`)

```tsx
export function HistoricThemeWrapper({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={`theme-historical ${className ?? ""}`}>{children}</div>;
}
```

A single, trivial wrapper so every historical surface gets the class the same way (Requirement 7.1) and so a grep/test for `.theme-historical` usage has one call site per component instead of a hand-typed class string that can drift.

### `HistoricCasePanel` (edit)

- Root `<div className="bg-white">` becomes `<HistoricThemeWrapper>` (keeps internal layout classes).
- Adds a `cb-mono`-replacement `Eyebrow`-style label rendering the fixed string `"From the case file"` above the existing `Case file · {ref}` line (Requirement 3.1).
- `ContentNote` already renders conditionally on `c.is_violent`; this stays first in the JSX among the violent-detail-bearing sections (charge, timeline, testimony) — verified by DOM order, not moved, since it already sits above `timeline`/`summary`/testimony sections in the current file. No structural change needed here beyond confirming order; the design keeps the note immediately after the header block and before any detail section, consistent with the design-system rule that the content note is the first thing in a violent case.
- `ConfidenceBadge` (already rendered) continues to show `Location_Confidence`; no change.
- Verdict acquittal handling: `VerdictBadge` is extended (see below) so "not guilty" renders with `color/verdict-not-guilty` and the word "Acquitted" rather than perpetrator-style framing, and the panel never renders a defendant name next to perpetrator wording for an acquitted person (Requirement 3.3).

### `VerdictBadge` (edit, `src/components/VerdictBadge.tsx` — read before editing; not shown above, inferred from usage)

- Add an `acquitted = verdict.trim().toLowerCase() === "not guilty"` branch that renders a neutral/acquittal style (per design-system: `color/verdict-not-guilty`, no dramatic treatment) instead of the crimson "guilty" styling.

### `MarkerPopup.tsx` — `HistoricPopup` (edit)

- Root `<div className="w-[300px]">` becomes `<HistoricThemeWrapper className="w-[300px]">`.
- Already shows verdict and outcome; this feature adds a `Location_Confidence` fact line (reusing `ConfidenceBadge` or an equivalent compact fact) so the popup satisfies Requirement 4.2 without duplicating the panel's full badge.
- `RecentPopup` is unchanged — verified (not edited) to confirm it has no `.theme-historical` ancestor and no atmospheric copy (Requirement 2.3).

### `SherlockMap.tsx` (edit)

- New derived value: `const mapTreatmentActive = historicalOn && !recentOn;`
- New JSX, conditionally rendered on `mapTreatmentActive`, added as a sibling of the existing MapLibre/Leaflet layers (order: MapLibre base → NLS raster layer → Leaflet markers → Vignette, so markers stay clickable and the vignette never intercepts pointer events):
  - NLS raster tile source/layer added to the MapLibre instance (added/removed via `map.addSource`/`map.addLayer` and their `remove` counterparts in a `useEffect` keyed on `mapTreatmentActive`, mirroring the existing `addLandmarkLabels` pattern).
  - A `<div className="pointer-events-none absolute inset-0 ...">` vignette using a CSS radial-gradient from the historical theme variables, with `transition: opacity 300ms` to satisfy the 300 ms removal requirement, disabled under `prefers-reduced-motion`.
  - An NLS credit line appended near the existing MapLibre attribution control (bottom-left), reusing the same visual slot rather than adding a new floating element.
- Tile error handling: the existing `map.on("error", ...)` handler is extended to detect errors whose source id is the NLS source, and on such an error the NLS layer is removed while `mapTreatmentActive`-driven vignette and markers are left untouched (Requirement 5.6).
- The dynamic/`ssr:false` loading (Requirement 5.7) is already satisfied in `src/app/page.tsx` (`dynamic(() => import("@/components/MapClient"), { ssr: false, ... })`); no change needed, only a regression check.

### `lib/theme.ts` (new)

```ts
export function mapTreatmentActive(historicalOn: boolean, recentOn: boolean): boolean {
  return historicalOn && !recentOn;
}

export function isAcquitted(verdict: string): boolean {
  return verdict.trim().toLowerCase() === "not guilty";
}

/** Fixed, reviewed microcopy strings used inside .theme-historical. Kept in
 *  one place so the word-count and banned-word checks (Req 6.1, 6.3) have a
 *  single source to scan instead of free text scattered across components. */
export const HISTORICAL_MICROCOPY = {
  caseFileLabel: "From the case file",
  nlsCredit: "Map: National Library of Scotland",
} as const;
```

## Data Models

No new persisted data model. One shape addition to the existing `HistoricalCase` type (`src/lib/mock-data.ts`) only if `geocode_confidence` is not already surfaced in the compact popup — it already exists on the type (`c.geocode_confidence`, used by `ConfidenceBadge` in the panel), so the popup change is a render-only addition, not a schema change.

## CSS Design (`src/app/globals.css`)

```css
/* Historical ("Casebook") theme — scoped, never leaks to recent content */
.theme-historical {
  --theme-hist-paper: #f4ecd8;
  --theme-hist-ink: #2a2117;
  --theme-hist-accent: #8f6418;   /* matches --cb-gold, reused per design system */
  --theme-hist-border: #c9b98f;
  --theme-hist-font-serif: var(--font-playfair), Georgia, serif;

  background: var(--theme-hist-paper);
  color: var(--theme-hist-ink);
}

.theme-historical h1,
.theme-historical h2,
.theme-historical h3 {
  font-family: var(--theme-hist-font-serif);
}

.theme-historical .theme-hist-grain {
  background-image: url("/textures/paper-grain.png"); /* static, no animation */
  opacity: 0.08;
  pointer-events: none;
}

.map-vignette {
  background: radial-gradient(ellipse at center, transparent 55%, rgba(20, 14, 8, 0.45) 100%);
  transition: opacity 300ms ease;
}

@media (prefers-reduced-motion: reduce) {
  .theme-historical *,
  .map-vignette {
    transition: none !important;
  }
}
```

No `@keyframes` is declared for `.theme-historical` or `.map-vignette`, satisfying the no-animation requirement; the only motion is the existing default Leaflet popup open behaviour and the one-shot opacity transition on the vignette, both exempted/disabled under reduced motion.

## Error Handling

- **NLS tile load failure**: caught by the existing MapLibre `"error"` event handler; the NLS layer is removed, the base map and vignette remain, and `console.error` logs the failure (same pattern already used for the base style). No user-facing error state is introduced — the fallback *is* the normal base map.
- **Missing historical fields** (`source_url`, `verdict`, `geocode_confidence`): these are already required/non-null per `AGENTS.md` ("Every case record must have a non-null `verdict` and `source_url`"); the panel and popup render them unconditionally rather than adding new fallback branches, consistent with existing code (`c.verdict`, `c.source_url` used directly, with `??` only for display-label fallbacks like `c.ref ?? c.id`).
- **Reduced motion**: handled declaratively in CSS (`prefers-reduced-motion`), not in JS, matching the existing `.cb-skeleton` pattern in `globals.css`.

## Testing Strategy

- **Unit/example tests**: fixed microcopy word-count and banned-word checks, contrast ratio of the four historical colour pairs, pin colour constants, CSS static-scan checks (no `.theme-historical`-scoped `@keyframes`/`animation`, variables declared only inside `.theme-historical`).
- **Property tests** (`fast-check` + React Testing Library, mirroring the project's existing TS stack — no test runner is currently configured, so Vitest + Testing Library is the recommended addition): generated `HistoricalCase` / `RecentAreaCount` / `RecentConcludedCase` records exercising the properties below, minimum 100 runs each.
- **Integration test**: one mocked MapLibre harness simulating an NLS tile `error` event, asserting the vignette and historical markers remain.

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system—essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: Historical views are wrapped in the theme

For any `HistoricalCase` record rendered by `HistoricCasePanel` or `HistoricPopup`, the rendered tree contains at least one element with the class `theme-historical` that is an ancestor of the case's title, verdict and source link.

**Validates: Requirements 1.2, 4.3, 7.1, 7.3**

### Property 2: Recent views never carry the historical theme

For any `RecentAreaCount` or `RecentConcludedCase` record rendered by `RecentCasePanel` or `RecentPopup`, the rendered tree contains zero elements with the class `theme-historical`, and contains none of the Historical_Theme microcopy strings, the paper-grain class, or the vignette class.

**Validates: Requirements 2.1, 2.2, 2.3, 7.2**

### Property 3: 100-year cutoff is a strict, consistent boundary

For any case year and reference "now" year, `isOlderThanHundredYears(year, now)` returns `true` if and only if `now - year > 100`, and a case rendered with `isOlderThanHundredYears(...) === false` is excluded from Case_Panel Historical_Theme styling (does not satisfy Property 1).

**Validates: Requirements 2.4**

### Property 4: Required case facts always render

For any `HistoricalCase` record with non-null `verdict`, `source_url` and `geocode_confidence`, `HistoricCasePanel` and `HistoricPopup` each render: the exact verdict text, an anchor whose `href` equals `source_url`, and the `geocode_confidence` value (as a Location_Confidence fact or badge).

**Validates: Requirements 3.2, 3.4, 4.2**

### Property 5: Acquittal is never shown as perpetration

For any `HistoricalCase` whose `verdict`, compared case-insensitively after trimming, equals `"not guilty"`, the rendered panel and popup use the acquittal/neutral verdict treatment (not the guilty treatment) and render no text node describing the case's named person with perpetrator wording (e.g. "the murderer", "committed by").

**Validates: Requirements 3.3**

### Property 6: Content note precedes violent detail, and only appears when needed

For any `HistoricalCase` with `is_violent: true`, the `ContentNote` element appears in document order before any element rendering `summary`, `timeline` or testimony/trial-paragraph content. For any case with `is_violent: false`, no `ContentNote` is rendered.

**Validates: Requirements 3.5, 4.4**

### Property 7: No gamification surface exists for historical content

For any set of `HistoricalCase` records rendered by `HistoricCasePanel` or `HistoricPopup`, the rendered tree contains no element exposing a numeric score, rank, or leaderboard-style ordering of victims or cases.

**Validates: Requirements 3.6, 6.5**

### Property 8: Map treatment, overlay, vignette and credit move together

For any pair of layer-visibility booleans `(historicalOn, recentOn)`, `mapTreatmentActive(historicalOn, recentOn)` equals `historicalOn && !recentOn`, and in the rendered map, the NLS tile overlay, the vignette and the NLS credit are each present if and only if `mapTreatmentActive` is `true` for that pair.

**Validates: Requirements 5.1, 5.2, 5.3, 5.5**

### Property 9: Turning on the recent layer clears the map treatment

For any map state where `mapTreatmentActive` was `true`, setting `recentOn` to `true` makes `mapTreatmentActive` `false` on the next evaluation, with no dependency on `historicalOn`'s prior value.

**Validates: Requirements 5.4**

## Non-Property (Example/Smoke) Checks

These acceptance criteria are fixed-value or static-configuration facts, not input-varying behavior, and are covered by example/smoke tests rather than property tests:

- 1.1, 1.3, 1.4, 2.5: CSS variables and rules exist and are scoped under `.theme-historical`; no `.theme-historical`-scoped declaration appears outside that selector.
- 1.5: WCAG contrast ratio ≥ 4.5:1 for each of the four fixed historical colour pairs (ink/paper, accent/paper, border/paper, muted/paper).
- 4.1: `buildMapIconHtml(category, "historical")` uses the fixed sepia/amber constants for background and border.
- 4.5, 6.2: no `@keyframes` or `animation` property is declared on any `.theme-historical`-scoped or `.map-vignette` rule.
- 5.6: simulated NLS tile `error` event leaves the vignette and historical markers in the DOM (1 integration test).
- 5.7: the map component is loaded via `dynamic(..., { ssr: false })` (already true; regression check only).
- 6.1, 6.3: every string in `HISTORICAL_MICROCOPY` is ≤ 8 words and excludes "haunted", "ghost", "blood", "curse" (case-insensitive).
- 6.4: a `prefers-reduced-motion` media rule disables transitions for `.theme-historical` and `.map-vignette`.
