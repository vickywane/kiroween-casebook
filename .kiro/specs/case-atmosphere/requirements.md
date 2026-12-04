# Requirements Document

## Introduction

The case-atmosphere feature gives the historical experience of Sherlock a "moody casebook" look: aged paper, serif type, sepia and amber colours, short atmospheric microcopy such as "From the case file", and a light vignette or paper grain. The styling covers the case file panel, historical pins and popups, and the map treatment (NLS historical overlay and vignette) when only the Historical layer is in view.

The styling is scoped to a `.theme-historical` wrapper with its own CSS variables. The existing `--cb-*` variables stay in place for everything else, so recent data cannot inherit historical styling. The feature uses no fog or flicker animation and no dramatic copy. It follows the tone-and-data-rules: the 100-year cutoff, the verdict rule, the source rule, the respect rules and the content note.

## Glossary

- **Sherlock_App**: The Next.js web application that shows crime data on a map of London.
- **Historical_Case**: A case record more than 100 years old (Old Bailey data, ending 1913).
- **Recent_Case**: A case record less than 100 years old (police.uk data).
- **Historical_Layer**: The map layer that displays Historical_Cases.
- **Recent_Layer**: The map layer that displays Recent_Cases.
- **Historical_Theme**: The set of styles applied inside the `.theme-historical` wrapper, defined by its own CSS variables (aged paper, serif type, sepia and amber colours).
- **Theme_Wrapper**: The DOM element with the `.theme-historical` class that scopes the Historical_Theme.
- **Case_Panel**: The panel that shows the details of one selected Historical_Case.
- **Historical_Popup**: The Leaflet popup shown for a Historical_Case pin.
- **Historical_Pin**: A map marker that represents one Historical_Case.
- **Recent_Popup**: The Leaflet popup variant (`cb-popup--recent`) shown for a Recent_Case pin.
- **Map_Treatment**: The sepia or dark map appearance made of the NLS historical tile overlay and the vignette.
- **Vignette**: A static, light darkening of the map edges.
- **Paper_Grain**: A static, low-contrast texture applied to Historical_Theme surfaces.
- **Atmospheric_Microcopy**: Short period-flavoured labels, for example "From the case file", used in the Historical_Theme.
- **Content_Note**: The notice shown on pages that display violent crime details.
- **Location_Confidence**: The precision of a pin's location match: exact address, street, or area.
- **NLS_Credit**: The attribution to the National Library of Scotland for its historical map tiles.

## Requirements

### Requirement 1: Casebook visual theme

**User Story:** As a visitor, I want the historical case content to look like an aged casebook, so that the past feels distinct from the present.

#### Acceptance Criteria

1. THE Sherlock_App SHALL define the Historical_Theme CSS variables for paper colour, ink colour, accent colour, border colour and serif font family inside the `.theme-historical` selector.
2. WHEN a Historical_Case is rendered in the Case_Panel or the Historical_Popup, THE Sherlock_App SHALL render it inside a Theme_Wrapper.
3. WHILE content is inside a Theme_Wrapper, THE Sherlock_App SHALL display headings in a serif typeface and surfaces in an aged-paper colour with sepia or amber accents.
4. WHERE Paper_Grain is applied, THE Sherlock_App SHALL render the grain as a static texture with no animation.
5. THE Sherlock_App SHALL keep text inside the Theme_Wrapper at a contrast ratio of at least 4.5:1 against its background.

### Requirement 2: Tone separation for recent data

**User Story:** As a visitor, I want recent data to stay plain and factual, so that real recent events are never treated as atmosphere.

#### Acceptance Criteria

1. THE Sherlock_App SHALL keep the existing `--cb-*` CSS variables unchanged for all elements outside a Theme_Wrapper.
2. WHEN a Recent_Case is rendered, THE Sherlock_App SHALL render it outside any Theme_Wrapper.
3. THE Sherlock_App SHALL render the Recent_Popup without Historical_Theme styles, Atmospheric_Microcopy, Paper_Grain or Vignette.
4. IF a case is less than 100 years old, THEN THE Sherlock_App SHALL exclude that case from the Case_Panel Historical_Theme styling.
5. THE Sherlock_App SHALL scope every Historical_Theme rule under the `.theme-historical` selector.

### Requirement 3: Case file panel

**User Story:** As a visitor, I want the case file panel to read like a page from a case file, so that each historical case feels like an archive document.

#### Acceptance Criteria

1. WHEN a Historical_Case is selected, THE Case_Panel SHALL display the Atmospheric_Microcopy label "From the case file".
2. THE Case_Panel SHALL display the verdict of the Historical_Case.
3. WHERE the verdict of a Historical_Case is "Not guilty", THE Case_Panel SHALL present the verdict as an acquittal and omit perpetrator labelling for the named person.
4. THE Case_Panel SHALL display a link to the source record of the Historical_Case.
5. WHEN the Case_Panel shows violent crime details, THE Case_Panel SHALL display the Content_Note before those details.
6. THE Case_Panel SHALL present case data without scores, rankings or gamification elements.

### Requirement 4: Historical pins and popups

**User Story:** As a visitor, I want historical pins and popups to carry the casebook look while still showing their evidence, so that atmosphere never replaces facts.

#### Acceptance Criteria

1. THE Historical_Pin SHALL use sepia or amber styling defined by the Historical_Theme.
2. WHEN a Historical_Pin is selected, THE Historical_Popup SHALL display the verdict, the source record citation and the Location_Confidence.
3. THE Historical_Popup SHALL render inside a Theme_Wrapper with aged-paper and serif styling.
4. WHEN a Historical_Popup shows violent crime details, THE Historical_Popup SHALL display the Content_Note.
5. THE Historical_Popup SHALL use no animation other than the default Leaflet popup open behaviour.

### Requirement 5: Historical map treatment

**User Story:** As a visitor, I want the map to take on a sepia, dark look when I view only historical data, so that the map matches the era being explored.

#### Acceptance Criteria

1. WHILE only the Historical_Layer is in view, THE Sherlock_App SHALL apply the Map_Treatment.
2. WHILE only the Historical_Layer is in view, THE Sherlock_App SHALL display the NLS historical tile overlay.
3. WHILE the Map_Treatment is applied, THE Sherlock_App SHALL display a static Vignette over the map that does not block pointer events.
4. WHEN the Recent_Layer becomes visible, THE Sherlock_App SHALL remove the Map_Treatment, the NLS historical tile overlay and the Vignette within 300 ms.
5. WHILE the NLS historical tile overlay is displayed, THE Sherlock_App SHALL display the NLS_Credit on the map.
6. IF the NLS historical tiles fail to load, THEN THE Sherlock_App SHALL display the base map with the Vignette and keep all Historical_Pins visible.
7. THE Sherlock_App SHALL load the map component with `dynamic` and `ssr: false`.

### Requirement 6: Restrained tone and motion

**User Story:** As a visitor, I want atmospheric wording that is restrained and respectful, so that the tone stays educational.

#### Acceptance Criteria

1. THE Sherlock_App SHALL write Atmospheric_Microcopy in a plain, period-flavoured register of no more than 8 words per label.
2. THE Sherlock_App SHALL use no fog, flicker, flashing or looping animation in the Historical_Theme.
3. THE Sherlock_App SHALL write Historical_Theme copy without the words "haunted", "ghost", "blood" or "curse".
4. WHEN the user's operating system requests reduced motion, THE Sherlock_App SHALL disable any transition within the Historical_Theme.
5. THE Sherlock_App SHALL keep the Historical_Theme free of gamification, scoring and ranking of victims or cases.

### Requirement 7: Verifiable theme isolation

**User Story:** As a developer, I want the theme to be easy to verify, so that regressions in tone separation are caught.

#### Acceptance Criteria

1. THE Sherlock_App SHALL expose the Theme_Wrapper through the class name `theme-historical` so that tests can query it.
2. WHEN automated tests render a Recent_Case view, THE Sherlock_App SHALL produce no element with the class `theme-historical` in that view.
3. WHEN automated tests render a Historical_Case view, THE Sherlock_App SHALL produce at least one element with the class `theme-historical` in that view.
