# Implementation Plan: Case Atmosphere

## Overview

Implementation language: TypeScript (Next.js 14 App Router, Tailwind, MapLibre/Leaflet), as used in the existing codebase. The work is additive: a scoped `.theme-historical` CSS block, a few pure helpers, a trivial wrapper component, small edits to the historic panel/popup/verdict badge, and a map treatment (NLS overlay, vignette, credit) in `SherlockMap.tsx`. Recent components are never given the theme. No test runner is configured yet, so the plan starts by adding Vitest, React Testing Library and fast-check.

## Tasks

- [x] 1. Set up test tooling
  - [x] 1.1 Add Vitest, React Testing Library, jsdom and fast-check
    - Add dev dependencies and a `test` script (`vitest --run`) in `package.json`
    - Create `vitest.config.ts` (jsdom environment, `@/` path alias matching `tsconfig.json`) and a setup file importing `@testing-library/jest-dom`
    - Add one trivial passing test to confirm the runner works
    - _Requirements: 7.1, 7.2, 7.3_

- [x] 2. Implement pure theme helpers
  - [x] 2.1 Create `src/lib/theme.ts` and the shared 100-year predicate
    - Add `mapTreatmentActive(historicalOn, recentOn)`, `isAcquitted(verdict)` and `HISTORICAL_MICROCOPY` (`"From the case file"`, `"Map: National Library of Scotland"`)
    - Export `isOlderThanHundredYears(year, now)` from `src/lib/hundred-year-rule.ts` if not already exported, and make the panel and pin logic call it instead of inlining the subtraction
    - _Requirements: 2.4, 3.1, 3.3, 5.1, 5.5, 6.1_

  - [ ]* 2.2 Write property test for the 100-year cutoff
    - **Property 3: 100-year cutoff is a strict, consistent boundary**
    - **Validates: Requirements 2.4**

  - [ ]* 2.3 Write unit tests for microcopy and acquittal helper
    - Every `HISTORICAL_MICROCOPY` string is at most 8 words and excludes "haunted", "ghost", "blood", "curse" (case-insensitive)
    - `isAcquitted` handles case and surrounding whitespace
    - _Requirements: 6.1, 6.3, 3.3_

- [x] 3. Add the scoped historical theme CSS
  - [x] 3.1 Add `.theme-historical` variables and rules to `src/app/globals.css`
    - Declare `--theme-hist-*` variables (paper, ink, accent, border, serif font) only inside `.theme-historical`; map values to the Figma `Casebook` mode variables and leave existing `--cb-*` untouched
    - Add serif heading rule, static `.theme-hist-grain` texture class (no animation), `.map-vignette` radial gradient with a 300 ms opacity transition
    - Add a `prefers-reduced-motion` rule disabling transitions for `.theme-historical *` and `.map-vignette`
    - Declare no `@keyframes` or `animation` for these selectors
    - _Requirements: 1.1, 1.3, 1.4, 2.1, 2.5, 5.3, 6.2, 6.4_

  - [ ]* 3.2 Write static CSS tests
    - Historical variables are declared only inside `.theme-historical`; every theme rule is scoped under that selector
    - No `@keyframes` or `animation` on `.theme-historical` or `.map-vignette` rules; reduced-motion rule exists
    - Contrast ratio is at least 4.5:1 for the ink/paper, accent/paper, border/paper and muted/paper pairs
    - _Requirements: 1.1, 1.5, 2.5, 4.5, 6.2, 6.4_

- [x] 4. Apply the theme to historical case surfaces
  - [x] 4.1 Create `src/components/HistoricThemeWrapper.tsx`
    - Render a `div` with class `theme-historical` plus optional `className`
    - _Requirements: 1.2, 7.1_

  - [x] 4.2 Add acquittal treatment to `VerdictBadge`
    - Read `src/components/VerdictBadge.tsx` first; use `isAcquitted` to render a neutral `color/verdict-not-guilty` style and the word "Acquitted" instead of guilty styling
    - _Requirements: 3.2, 3.3_

  - [x] 4.3 Confirm historical pin styling uses sepia/amber constants
    - Locate `buildMapIconHtml` and ensure the `"historical"` variant uses the fixed sepia/amber background and border; edit only if it does not
    - _Requirements: 4.1_

  - [x] 4.4 Edit `HistoricCasePanel` to use the theme
    - Replace the root wrapper with `HistoricThemeWrapper`; add the "From the case file" label from `HISTORICAL_MICROCOPY` above the existing case reference line
    - Keep `ContentNote` rendered before charge, timeline, summary and testimony sections; keep verdict, source link and `ConfidenceBadge` rendered
    - Never show perpetrator wording next to an acquitted named person
    - _Requirements: 1.2, 1.3, 3.1, 3.2, 3.3, 3.4, 3.5, 3.6_

  - [x] 4.5 Edit `HistoricPopup` in `src/components/MarkerPopup.tsx`
    - Replace the root `div` with `<HistoricThemeWrapper className="w-[300px]">`
    - Add a compact Location_Confidence fact from `geocode_confidence`; keep verdict and source citation; render `ContentNote` when violent details are shown
    - Leave `RecentPopup` and `RecentCasePanel` unchanged
    - _Requirements: 2.3, 4.2, 4.3, 4.4, 4.5_

  - [ ]* 4.6 Write property test for theme wrapping and required facts
    - **Property 1: Historical views are wrapped in the theme**
    - **Property 4: Required case facts always render**
    - **Validates: Requirements 1.2, 3.2, 3.4, 4.2, 4.3, 7.1, 7.3**

  - [ ]* 4.7 Write property test for acquittal handling
    - **Property 5: Acquittal is never shown as perpetration**
    - **Validates: Requirements 3.3**

  - [ ]* 4.8 Write property tests for content note order and no gamification
    - **Property 6: Content note precedes violent detail, and only appears when needed**
    - **Property 7: No gamification surface exists for historical content**
    - **Validates: Requirements 3.5, 3.6, 4.4, 6.5**

  - [ ]* 4.9 Write property test for recent-tone isolation
    - **Property 2: Recent views never carry the historical theme**
    - **Validates: Requirements 2.1, 2.2, 2.3, 7.2**

- [x] 5. Checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 6. Implement the historical map treatment
  - [x] 6.1 Derive `mapTreatmentActive` and render vignette and credit in `SherlockMap.tsx`
    - Compute `mapTreatmentActive(historicalOn, recentOn)` from existing state
    - Render the `.map-vignette` div (`pointer-events-none`, absolutely positioned above markers) and the NLS credit line in the bottom-left attribution slot, each only when `mapTreatmentActive` is true
    - Respect `prefers-reduced-motion` via the CSS added in task 3.1
    - _Requirements: 5.1, 5.3, 5.4, 5.5_

  - [x] 6.2 Add the NLS raster overlay and tile error handling
    - In a `useEffect` keyed on `mapTreatmentActive`, add or remove the NLS raster source and layer on the MapLibre instance, following the existing `addLandmarkLabels` pattern
    - Extend the existing `map.on("error", ...)` handler: for errors from the NLS source, remove the NLS layer, log with `console.error`, and leave the vignette and Historical_Pins in place
    - Confirm the map is still loaded via `dynamic(..., { ssr: false })` in `src/app/page.tsx` (no change expected)
    - _Requirements: 5.2, 5.4, 5.6, 5.7_

  - [ ]* 6.3 Write property test for map treatment consistency
    - **Property 8: Map treatment, overlay, vignette and credit move together**
    - **Validates: Requirements 5.1, 5.2, 5.3, 5.5**

  - [ ]* 6.4 Write property test for recent layer clearing the treatment
    - **Property 9: Turning on the recent layer clears the map treatment**
    - **Validates: Requirements 5.4**

  - [ ]* 6.5 Write integration test for NLS tile failure and SSR loading
    - Mock MapLibre, emit an NLS tile `error` event, assert the vignette and historical markers remain
    - Assert `src/app/page.tsx` loads the map client with `ssr: false`
    - _Requirements: 5.6, 5.7_

- [x] 7. Final checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

## Notes

- Tasks marked with `*` are optional and can be skipped for a faster MVP
- Each task references specific requirements for traceability
- Colours, fonts and radii map to the Figma `Casebook` variables; do not introduce new values
- Recent components must stay free of `.theme-historical`, microcopy, grain and vignette
- Property tests use fast-check with at least 100 runs each

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1"] },
    { "id": 1, "tasks": ["2.1", "3.1"] },
    { "id": 2, "tasks": ["2.2", "2.3", "3.2", "4.1", "4.2", "4.3"] },
    { "id": 3, "tasks": ["4.4", "4.5"] },
    { "id": 4, "tasks": ["4.6", "4.7", "4.8", "4.9"] },
    { "id": 5, "tasks": ["5"] },
    { "id": 6, "tasks": ["6.1"] },
    { "id": 7, "tasks": ["6.2"] },
    { "id": 8, "tasks": ["6.3", "6.4", "6.5"] },
    { "id": 9, "tasks": ["7"] }
  ]
}
```
