# Kiro prompt: new data sources for Sherlock

> Paste everything below the line into Kiro. Facts marked **(verified 2026-12-04)** were checked against the live sources with real requests. Re-check anything that has a release date before relying on it.

---

You are working in the Sherlock repo, a Next.js app that maps historical (Old Bailey, 1674–1913) and recent (police.uk) crime in London. You will build ingestion for three new sources, improve the existing police.uk ingest, and set up Kiro hooks that protect data quality.

Work like a senior data engineer. Data quality matters more than coverage. When a source is ambiguous, **stop and report**; never guess. Do not invent fields, codes or category mappings. Read them from the data and fail loudly on anything unknown.

## 0. Read first, and do not break

Read these before writing any code:

- `.kiro/steering/tone-and-data-rules.md`: non-negotiable rules (two tones, 100-year rule, verdict rule, source rule, respect rules).
- `AGENTS.md`, `docs/architecture.md`, `.kiro/specs/data-ingestion.md` (the spec is out of date; you will update it).
- `scripts/lib/db.ts` (schema v4 and its CHECK constraints), `scripts/lib/provenance.ts`, `scripts/ingest-police.ts`, `scripts/policeuk/{api,transform}.ts`, `scripts/ingest-oldbailey.ts`, `scripts/oldbailey/parse.ts`, `scripts/load-dynamo.ts`, `src/lib/server/area.ts`, `src/lib/area-types.ts`.

Patterns every new ingest must follow (copy them from `ingest-police.ts`):

1. **Raw stage.** Save the exact downloaded bytes under `data/raw/<source>/…` with a `.meta.json` sidecar holding `{request, retrieved_at, sha256}`. `--offline` rebuilds from raw only, and `--refresh` re-downloads.
2. **Published stage.** Write to `data/sherlock.db` in one transaction. Every row carries `source`, `source_url`, `licence`, `attribution_text`, `retrieved_at`, `upstream_version` (sha256 or release id) and `transform_version` (`getTransformVersion()`).
3. **Report.** Write `data/reports/<source>-<timestamp>.json` and add an `ingest_runs` row, with counts in, counts out and every reject grouped by reason. A run never drops rows silently.
4. **Pure transforms.** Parsing and aggregation live in pure modules with unit tests that use small fixtures in the repo. Tests never touch the network. Run them with `yarn test:etl`.
5. **Schema changes.** Bump `SCHEMA_VERSION` and add any new generated table to the drop list in `openDb`. Repeat the data rules as CHECK constraints, and never loosen an existing CHECK.

Hard constraints:

- Do **not** run `load:dynamo` without `--dry-run`, and never with `--create`. Do not touch AWS.
- Do **not** commit anything under `data/` (it's git-ignored on purpose).
- Do **not** change the Old Bailey transcript work that was just added (`historical_trials`, full proceedings, case names) or the panel that shows it, except where a step below says so.
- Do **not** change these two open decisions. They belong to the project owner:
  1. Sexual offences, infanticide and similar trials are currently **included**. The filter was removed on purpose.
  2. Full transcripts name acquitted defendants inside the court text. Structured fields (`defendant_name`, `case_name`, `people_json`) keep them null.
- Recent data stays **aggregate only**: no names and no individual case records, under the 100-year rule.
- Don't add sources that aren't listed here. Section 7 lists the sources that were assessed and rejected.

## 1. police.uk: move to the bulk archive and add outcomes

**Why.** The current ingest uses the API, one polygon per neighbourhood. That works for City of London (about 9.6k crimes a month), but a Met-wide pull would mean hundreds of polygons a month under a 10,000-crime cap per request. The monthly bulk archive includes everything, plus outcomes.

**Source (verified 2026-12-04).**
- `https://data.police.uk/data/archive/latest.zip` redirects with a 302 to `https://policeuk-data.s3.amazonaws.com/archive/<YYYY-MM>.zip`. Currently `2026-09.zip`, **1.73 GB**, 4,475 files, **36 months (2023-10 to 2026-09)**.
- Files are named `<YYYY-MM>/<YYYY-MM>-<force>-{street,outcomes,stop-and-search}.csv`.
- `metropolitan-street` and `metropolitan-outcomes` are present for all 36 months, and so is `city-of-london`. `btp-street` covers only **16 months (2023-10 to 2025-01)**, and there is **no** `btp-outcomes`.
- The street CSV has these columns: `Crime ID, Month, Reported by, Falls within, Longitude, Latitude, Location, LSOA code, LSOA name, Crime type, Last outcome category, Context`.
- The outcomes CSV has these columns: `Crime ID, Month, Reported by, Falls within, Longitude, Latitude, Location, LSOA code, LSOA name, Outcome type`.
- Licence: Open Government Licence v3.0 (unchanged).

**Build.**
1. Add `--source archive|api` to `ingest:police`, with `archive` as the default. Download the archive into `data/raw/policeuk/archive/<release>.zip`. Resume interrupted downloads, check the size against `Content-Length`, and record its sha256. Read members with streaming and **never load the whole zip or a whole CSV into memory at once**. You can also read just the needed members with HTTP range requests. That works on this S3 object and avoids storing 1.7 GB.
2. Ingest `metropolitan` and `city-of-london` (and `btp` where present) for every month in the archive.
3. Keep the API only for neighbourhood lists and boundaries (`/{force}/neighbourhoods`, `/{force}/{id}/boundary`, cached in raw as now) and for the category mapping (below).
4. Keep every invariant in `aggregateMonth`: each crime is owned by the neighbourhood whose boundary contains its point, street rows add up to neighbourhood totals, crimes are de-duplicated by ID, and unowned crimes are counted and reported. CSV rows have no police.uk street id, so key a street by `(force, rounded lat 6dp, rounded lon 6dp, Location)`. Document the new row id format. With about 600 Met neighbourhoods, use a bounding-box prefilter (or an LSOA-to-neighbourhood cache) before point-in-polygon.
5. **Outcomes.** Add per-group outcome counts next to each `(force, neighbourhood, street, month, category)` count, in a new table or new columns; your choice, but justify it. Use `Last outcome category` from the street file of the **latest** archive as each crime's current state. Record the archive release as `outcome_as_of`, because the same crime's outcome changes from release to release.
6. Map outcome text to a small, stable set of groups with an explicit table, and **fail the run on any value not in the table**:

   | Group | police.uk values |
   |---|---|
   | `no_suspect` | Investigation complete; no suspect identified |
   | `under_investigation` | Under investigation |
   | `unable_to_prosecute` | Unable to prosecute suspect · Formal action is not in the public interest · Further investigation is not in the public interest · Further action is not in the public interest |
   | `charged` | Suspect charged · Suspect charged as part of another case · Awaiting court outcome |
   | `out_of_court` | Local resolution · Offender given a caution · Offender given penalty notice |
   | `other_organisation` | Action to be taken by another organisation |
   | `none` | empty (all anti-social behaviour) |

   This table lists only values **seen in the 2026-09 Met files and the City API**. Older months may hold others, such as drugs possession warnings or community resolutions. Before you finalise it, list the distinct values across all 36 months of both forces, add each new one with its exact wording, and list your additions in the final report. Don't guess wording.

**Edge cases (all observed in the 2026-09 Met files unless marked otherwise):**
- **Anti-social behaviour has no Crime ID and no outcome.** All 18,043 ASB rows have an empty `Crime ID`. Don't de-duplicate on an empty id, and leave ASB out of outcome shares completely (otherwise shares are skewed by about 20%).
- **Duplicate Crime IDs.** 3 IDs appear twice in one month. De-duplicate and report them.
- **Crimes outside London.** 22 Met rows have LSOAs outside the 32 boroughs. They will fall in no neighbourhood. Report them as `unowned` and don't force them into the nearest neighbourhood.
- **Outcome rows are dated by when the outcome happened, not when the crime did.** Only 43,543 of 89,391 outcome rows refer to a crime in the same month's street file, and 3,327 crimes have more than one outcome row in a month. Don't join `outcomes.csv` month by month. If you use it (say, for time to outcome), join on Crime ID across all months.
- **Recent months are mostly "Under investigation"** (28,558 of 71,283 non-ASB crimes in 2026-09). Store `outcome_as_of` so the UI can say "as of September 2026" and hold back or flag outcome shares for the latest 3 months.
- **There are no court verdicts.** "Awaiting court outcome" is the last state police.uk gives. No recent record can ever count as "concluded", so names remain impossible.
- **Category names differ between the CSV and the API.** The CSV says "Violence and sexual offences" while the API slug is `violent-crime`. Build the mapping from `GET /api/crime-categories?date=<month>` (verified to return `{url, name}` pairs), save that response in raw, and fail on any unmapped `Crime type`. Existing rows and the UI use the slugs.
- **BTP stopped publishing after 2025-01** (and the API returns 0 BTP crimes for 2026-09 around Liverpool Street, against 111 for 2024-12). Mark BTP months as "not published", not zero, and make sure nothing downstream shows "0 crimes" at stations for those months.
- **The BTP file covers the whole country.** Keep only rows inside a Met or City neighbourhood boundary (or a London LSOA) and report how many were dropped. In the CSVs, BTP crimes are in `btp-street.csv`, not in the Met or City files (every 2026-09 Met row has `Reported by = Metropolitan Police Service`). The API instead mixes them into force queries with `location_type = "BTP"`, which `forceFor()` handles today.
- **police.uk keeps only 36 months.** When a month leaves the archive, keep the rows and raw files you already have. Never delete a month just because the new release doesn't include it.
- **Releases revise older months.** Each run replaces all months present in the release, using the existing delete-then-insert per `(source, month, force)`, inside one transaction.
- **Possible upstream anomaly to check, not fix.** Met "Criminal damage and arson" is only 207 crimes in 2026-09, which looks far too low for London. Compare it with the London Datastore (section 2) for the same month and record the gap in the report.
- **Parity test (required).** For City of London, one month, the archive path must produce **exactly** the same neighbourhood × category counts as the existing API path for `force = city-of-london`. Compare BTP separately, because the two paths source BTP differently. Add this as a test with saved fixtures or as an `--verify-parity` flag. If the counts differ, report the exact crime IDs and stop. Don't adjust either path to force a match.
- **Stop-and-search: do not ingest.** It's missing Met months (33 of 36) and holds per-person ethnicity, age and gender. Leave it out under the respect rules and write that down in `docs/architecture.md`.

## 2. London Datastore: MPS crime by LSOA (longer recent trends)

**Source (verified 2026-12-04).** The dataset "MPS Recorded Crime: Geographic Breakdown" is at `GET https://data.london.gov.uk/api/dataset/recorded_crime_summary`, which redirects to `/api/v2/dataset/...`. The licence is **Open Government Licence v2** (not v3). The old CKAN `package_search` ignores `q`, so don't use it.

**What's there.** Wide CSVs with one row per `LSOA Code, LSOA Name, Borough, Major Category, Minor Category` and one column per month (`YYYYMM`):

| Resource (title) | id today | Months | Notes |
|---|---|---|---|
| MPS LSOA Level Crime (Historical).csv | `276` | 2010-04 to 2023-08 | 4,988 LSOAs, 113,301 rows |
| MPS LSOA Level Crime (Historical).csv | `04d` | 2020-10 to 2024-09 | same title as `276`, different content |
| MPS LSOA Level Crime.csv (most recent 24 months) | `1b0` | 2024-04 to 2026-04 | **2024-04 is a stub: 50 crimes in total, against about 70,000 elsewhere** |
| MPS LSOA Level Crime.csv | `1l6` | 2024-02 to 2026-01 | older duplicate |

Ward files work too: 679 ward codes, **all** matching ONS December 2024 ward codes.

**Build** `scripts/ingest-datastore.ts` writing a **new table** `recent_lsoa_counts` (don't reuse `recent_area_counts`: the category taxonomy and geography are different). Columns at least: `lsoa_code, month (YYYY-MM), major_category, minor_category, minor_category_normalised, count, resource_id, resource_title, resource_updated_at` plus the standard provenance columns. Store non-zero cells only, and document that a missing cell inside a covered month means 0.

**Edge cases:**
- **Resource ids change and titles repeat.** Never hard-code ids or URLs. On every run, list the resources from the dataset API, read each candidate's header, and choose files by **month coverage**, not by title or id. Record which resource supplied each month.
- **Months overlap.** For a month present in more than one file, use the file with the newest `updatedAt` and report the differences. Small revisions are normal (2020-10: 68,541 against 68,545; 2023-08: 73,542 against 73,572).
- **Stub months.** Reject any month whose London-wide total is below 50% of the median of its neighbouring months, if another file has that month in full. If none does, fail the run. The 2024-04 column in `1b0` must lose to `04d`.
- **Columns aren't in order.** The header lists `201903…202002, 201901, 201902, 201004…`. Map columns by name.
- **The file has a byte-order mark.** Read it as `utf-8-sig`, or the first column name won't match.
- **Category names change over time.** Burglary appears as `BURGLARY IN A DWELLING`, then `DOMESTIC BURGLARY`, then `BURGLARY - RESIDENTIAL`, `RES BURGLARY OF A HOME` and `RES BURGLARY OF UNCONNECTED BUILDING`. There are punctuation variants (`PUBLIC FEAR ALARM OR DISTRESS` against `PUBLIC FEAR, ALARM OR DISTRESS`), and `STALKING AND HARASSMENT` and `DEATH SERIOUS INJURY ILLEGAL DRIVING` appear partway through. Write an explicit normalisation table, mark series breaks, and recommend trends at **major category** level (10 stable majors). Fail on any unknown minor category.
- **No City of London.** The file covers the Met only (32 boroughs). City figures come from police.uk. Never show City as zero.
- **It runs about 5 months behind police.uk** (it ends 2026-04, police.uk ends 2026-09). Don't put the two side by side as if they covered the same months.
- **The codes are LSOA 2021.** 4,988 of 4,988 (and 4,991 in `04d`) match the IMD 2025 LSOA 2021 list, including 335 codes that only exist in 2021. Assert a ≥ 99.9% join to the boundary file and fail otherwise.
- **Cross-check.** For each month covered by both sources, compare Met totals by major category with police.uk (map police.uk categories to Datastore majors only where the mapping is clear). Report the ratio and don't "fix" either source.

## 3. Boundaries and deprivation (context layers)

**LSOA 2021 boundaries (verified).** The London Datastore dataset `statistical-gis-boundary-files-london` has the resource `statistical-lsoa2021-boundaries-london-borough.zip` (about 20 MB). It contains **33 per-borough shapefiles in British National Grid (EPSG:27700)**.
- Reproject to WGS84 (EPSG:4326), merge into one layer, keep `LSOA21CD`/`LSOA21NM`, and simplify for the web, keeping shared borders identical (topology-aware: mapshaper or TopoJSON).
- Set and enforce a size budget (aim for ≤ 2 MB gzipped).
- Validate polygons, and check that every crime LSOA has a shape and every shape lies inside the London bounding box.
- Output a static file under `public/` and record its sha256 in the build META.

**Wards (verified).** ONS `Wards_December_2024_Boundaries_UK_BGC` FeatureServer layer 0 (`services1.arcgis.com/ESMARspQHYMw9BZ9/...`). Filter `LAD24CD LIKE 'E09%'`, request `outSR=4326`, `f=geojson`. It returns **704** London wards (679 Met plus 25 City), and `maxRecordCount` is 2000. Still paginate with `resultOffset` and stop on `exceededTransferLimit`.

**IMD 2025 (verified).** GOV.UK "English indices of deprivation 2025", File 7 CSV (`File_7_IoD2025_All_Ranks_Scores_Deciles_Population_Denominators.csv`, 33,755 LSOAs, 56 columns, first column `LSOA code (2021)`). Find the file through `https://www.gov.uk/api/content/government/statistics/english-indices-of-deprivation-2025` attachments, not a hard-coded media URL. Keep the IMD rank and decile and the population denominator. Join rate to the Datastore LSOAs is **100%** today; assert ≥ 99.9%.
- **Respect rules.** IMD is a ranking of areas. Show it as plain context ("decile 2 of 10, where 1 is most deprived") in the recent tone only. Never combine it with crime into a score, and never use words like "dangerous". Leave the IoD "Crime" domain out completely, because it would be circular.

## 4. Digital Panopticon: Judges' Reports (adds to existing historical pins)

**Source (verified).** figshare article `5712118`, file `dp_jrc_20171218.csv`, **CC BY 4.0** (a different licence from Old Bailey's CC BY-NC 4.0; credit both). It has 1,127 rows from 1779 to 1827, and 830 have a `trial_date`. Columns: `dp_id, given, surname, aliases, age, court, trial_date, crime, initial_sentence, sentence_type, sentence_commuted, grounds_clemency, recommendation, recommendation_type, additional_info, doc_description, doc_date, doc_type, tna_reference, tna_discovery_id`. Find the file through `https://api.figshare.com/v2/articles/5712118`.

**Build** `scripts/ingest-petitions.ts` writing `historical_petitions` with every column kept in full (no shortening), plus `trial_id` (nullable), `match_method` and `match_note`. Set `source_url` to `https://discovery.nationalarchives.gov.uk/details/r/<tna_discovery_id>`, which every row has. Link to trials in `historical_trials` (all trials, not just those on the map):
1. Exact match: `trial_date == historical_trials.date` and the normalised surname matches a **named** defendant in `people_json`. Only convicted defendants are named, and petitions concern convicted people.
2. Use the given name to break ties. If it's still ambiguous, leave it unlinked and record the candidates in `match_note`.
3. Normalise names: case, punctuation, `Mc`/`Mac`, and the `aliases` column. Never use fuzzy matching beyond that without reporting it as a separate `match_method`.
4. `trial_date` may be a day inside a session rather than the session date in the trial id. Try a match within the session only as a second, labelled method.

**Baseline to beat (measured).** Exact date plus surname against only the trials on the map gave **120 unique links and 12 ambiguous**. Report your numbers by method. Don't assert a fixed count in tests.

**Expose:** add petitions to the trial META item in `load-dynamo.ts` (`TRIAL#<id>`, `SK META`) and to `GET /api/trial/[id]`, with their own source URL and licence.

## 5. Old Bailey follow-ups (do after 1–4)

1. **Geocoding coverage.** Only 3,140 of 25,590 place names were ever geocoded, because `--max-queries` defaults to 900 Nominatim lookups per run. Make the ingest resumable and able to run for long periods, with the cache saved often. Keep to Nominatim's usage policy: at most 1 request a second, the existing identifying User-Agent, and no parallel requests. Report coverage by decade.
2. **Places for 1840–1913.** The XML has **no crime-location markup after about 1834** (0 of about 107,000 charges). Pull place phrases from the **indictment wording only**, not from witness testimony ("I live at …" is usually a home, not where the crime happened). Use a new `geocode_source = 'text'`, set confidence to `street` at best, add `'text'` to the `AreaCase["geocode_source"]` union, and update `basis()` in `src/lib/historic.ts` so the panel says how the place was found. Hand-check precision on a random sample of 100 and put the result in the report. A rough regex finds a street or parish phrase in about 13% of these charges.
3. **One 100-year rule.** The rule is checked three ways today: `db.ts` uses a fixed `year < 1926`, `load-dynamo.ts` uses the current year minus 100, and `.kiro/hooks/validate-case-record.md` adds a "concluded" exception. Put the cutoff in one module that all three use, generate the SQLite CHECK from it when the schema is created, and **don't** add the "concluded" exception to the code. No source can prove a recent case is concluded. Point out the difference to the owner rather than deciding it.

## 6. Kiro hooks to set up

Create these as **real Kiro hooks** (the native hook format, so they appear in the Agent Hooks panel), not Markdown notes. The current `.kiro/hooks/validate-case-record.md` is Markdown and probably isn't registered; replace it with hook 1. Hooks must be fast. None of them may download archives or write to AWS on save.

| # | Name | Trigger | Action |
|---|---|---|---|
| 1 | Validate case and trial records | File saved: `scripts/**/*.ts`, `src/app/api/**/*.ts`, `src/lib/server/**/*.ts` | Ask the agent to check the changed code against the steering rules: verdict non-empty; `source_url`, `licence`, `attribution_text` on every row; no names for cases under 100 years old; no defendant name without a guilty verdict; recent data aggregate only. It reports the rule and line that break. |
| 2 | ETL unit tests | File saved: `scripts/**/*.ts` | Run `yarn test:etl` and show failures. |
| 3 | Schema guard | File saved: `scripts/lib/db.ts` | Ask the agent to confirm that `SCHEMA_VERSION` was bumped if any table changed, new generated tables are in the `openDb` drop list, no CHECK was loosened, and `load-dynamo.ts`, `area-types.ts` and the API match the new columns. |
| 4 | Ingest report review | File created: `data/reports/*.json` | Ask the agent to compare it with the previous report from the same source and flag: reject rate up more than 1 point, missing or stub months, unknown categories or outcomes, unowned crimes over 1%, join rates under 99.9%, failed parity, police.uk/Datastore gaps. Summarise in plain words. |
| 5 | Refresh police.uk release | Manual | Run `yarn ingest:police --source archive && yarn load:dynamo --dry-run`. It never loads AWS. |
| 6 | Check upstream releases | Manual | Read-only check: latest month in `/api/crimes-street-dates` against the database, Datastore resources and `updatedAt` against the last run, IMD and figshare versions. Print what's new. No downloads. |
| 7 | Licence and attribution guard | File created or saved: `scripts/ingest-*.ts` | Ask the agent to confirm that the source's licence and attribution text are written on every row and listed in `README.md` and `docs/architecture.md`. CC BY-NC (Old Bailey), CC BY (Digital Panopticon), OGL v2 (Datastore) and OGL v3 (police.uk, ONS, GOV.UK) are all different. |
| 8 | Two-tone guard | File saved: `src/components/**/*.tsx` | Ask the agent to check that any component that renders recent, LSOA, outcome or IMD data uses the plain recent tone, with no casebook styling, atmospheric copy or rankings. |

## 7. Assessed and rejected (do not build)

| Source | Reason |
|---|---|
| London Lives 1690–1800 (figshare 4797829) | 694k place tags but **no verdict or offence markup** in any of the 1,624 files. Fails the verdict rule. |
| Digital Panopticon record linkages / life archives | Still marked "to be deposited". Not available. |
| Habitual Criminals Register 1881–1925 | Physical descriptions of individuals, few London locations, dates at the 100-year boundary. Respect risk. |
| DP Calendars of Prisoners 1836–1889 | Good verdict coverage (79%), but its only location is the session house, so every pin would stack on two courthouses. Possible later as a statistics panel only, not a map layer. |
| Wikidata | 105 crime or trial items in a London bounding box, 6 before 1926, none with a verdict. |
| TNA Discovery API | Works without a key, but `places`/`people` are empty and there are no coordinates. Use it only for source links (section 4). |
| Home Office recorded-crime tables | Quarterly, force level, ODS files whose URLs change each release. Coarser than the Datastore. |
| Booth poverty maps (LSE) | 12 scanned sheets with no licence stated. The web tiles use LSE's own MapTiler key. Don't use them without written permission. |
| police.uk stop-and-search | See section 1. |

## 8. Order of work and definition of done

Order: **1 → 2 → 3 → 4 → 6 → 5.** Set up the hooks before the long-running Old Bailey work.

Each source is done when:
- `yarn ingest:<source>` runs from scratch, and again with `--offline`, giving byte-identical tables (apart from `retrieved_at`).
- The report JSON shows counts in, counts out and every reject by reason, and the edge cases above appear as named counters.
- Unit tests cover the transform, the category/outcome mapping (including the "unknown value fails" path) and every edge case listed for that source, using small committed fixtures.
- `yarn test:etl`, `npx tsc --noEmit` and `npx eslint` pass.
- `yarn load:dynamo --dry-run` builds the items with no validation failures, and every new item type is documented in the key-layout comment at the top of `load-dynamo.ts`. Keep each item under 400 KB.
- `.kiro/specs/data-ingestion.md` is rewritten to match reality (it still mentions `testimony_excerpt` and an AI summary that don't exist), and `README.md` and `docs/architecture.md` list each source with its licence, refresh rate and known limits.

Finally, report back with: what was built, the numbers from each report (rows, rejects by reason, join rates, parity result, the police.uk/Datastore gap), every value you had to add to a mapping table, and anything that needs the owner's decision.
