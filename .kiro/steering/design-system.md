---
inclusion: fileMatch
fileMatchPattern: ["src/components/**/*.tsx", "src/app/**/*.css", ".kiro/specs/**/design.md"]
---

# Design system: use the Figma file, don't invent styles

The source of truth for every visual decision is the Figma file **Sherlock** (file key `ly8oJl6FNfD8nuGesz7dR4`), read through the Figma MCP server. Before you design or build UI, read the relevant frame and reuse its variables, text styles and components. Never add a new colour, font or radius when one exists.

## Pages

| Page | Use it for |
|---|---|
| Foundations & Components (`3:2`) | Variables, text styles, components |
| Screens (`3:3`) | Reference screens. Case files: `M5 · Case file (historic)` `10:2564`, `T2 · Case file (portrait)` `17:10731`, `D2 · Case file (panel over map)` `11:1889`, `M6 · Recent case (plain tone)` `10:3452` |
| Theme showcase (`3:5`) | How each theme mode looks |

New atmosphere work goes on a new page called **Atmosphere — Kiroween**. Do not edit the existing pages.

## Variables (collection `Theme`)

Modes: `Casebook` (default), `Haunted`, `Plain`, `Light`, `Dark`.

- Colours: `color/bg`, `color/surface`, `color/surface-alt`, `color/ink`, `color/ink-muted`, `color/border`, `color/accent`, `color/on-accent`, `color/highlight`, `color/highlight-soft`, `color/verdict-guilty`, `color/verdict-not-guilty`.
- Map: `map/land`, `map/street`, `map/street-major`, `map/water`, `map/park`, `map/building`.
- Recent tone: `recent/surface`, `recent/surface-alt`, `recent/ink`, `recent/ink-muted`, `recent/accent`, `recent/border`.
- Shape: `radius/card`, `radius/button`, `radius/chip` (all 2), `border/card` (1).
- Fonts: `font/display` Playfair Display Bold, `font/body` Lora, `font/mono` Special Elite.

In Figma, bind fills to these variables and switch modes on the frame. In code, map them to CSS custom properties in `src/app/globals.css`. Do not hardcode hex values that a variable covers.

A second collection, `Status`, holds the case status colours (`status/<state>/fg` and `/bg`). It belongs to the recent tone only.

## Text styles

- `Display/XL` 36, `Display/L` 28, `Display/M` 22: Playfair Display Bold. Case titles.
- `Serif/Body`, `Serif/Body Bold`, `Serif/Small`, `Serif/Testimony` (Lora Italic 18): historic prose and trial extracts.
- `Mono/Label`, `Mono/Caption`: Special Elite 12. Case-file labels ("CASE FILE · T1785…").
- `UI/*` (Inter): navigation, buttons, stats and all recent-tone text.

## Components to reuse

Button, Icon button, Chip, Map pin, Location confidence, Case card / Historic, Case card / Recent, Case row / Historic, Timeline step, Content note, Source row, Notice, Tab bar, Logo, Map / Base, Map popup / Historic, Map popup / Recent, Compare row, Area stat, Layer toggle, Theme option. Icons are `Icon/*` (Lucide-style, including `Icon/ghost`, `Icon/scale`, `Icon/book-open`). `Verdict badge (deprecated)` must not be used.

## Tone rules (from tone-and-data-rules.md)

- `Casebook` and `Haunted` modes, paper textures, seals, fog, sound and page-flips are for the **historic layer only**.
- Anything that shows police.uk, Datastore, LSOA, outcome or IMD data uses the `recent/*` variables and `UI/*` text styles, with no atmosphere.
- The content note stays the first thing in a violent case. Effects never decorate violence; the verdict seal is the only dramatic moment.
- A not-guilty verdict uses `color/verdict-not-guilty` and a neutral treatment, never a dramatic one.
- Honour `prefers-reduced-motion`: no flip animation, no fog, no autoplay sound.
