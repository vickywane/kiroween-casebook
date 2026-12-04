# Spec: Data Ingestion

## Goal

Build `data/sherlock.db` (SQLite) from public sources, then load it into DynamoDB with `scripts/load-dynamo.ts`. The app reads only DynamoDB, through API routes.

Every ingest has three stages: **raw** (exact downloaded bytes under `data/raw/<source>/` with a `.meta.json` sidecar holding `request`, `retrieved_at`, `sha256`), **published** (one transaction into `data/sherlock.db`) and **report** (`data/reports/<source>-<timestamp>.json` plus an `ingest_runs` row, with counts in, counts out and every reject by reason). `--offline` rebuilds from raw only. Transforms are pure modules with tests in `scripts/**/*.test.ts` (`yarn test:etl`), using committed fixtures and no network.

The schema is `scripts/lib/db.ts`. Bumping `SCHEMA_VERSION` drops and rebuilds every generated table; data rules are repeated there as `CHECK` constraints.

## Sources and tables

| Command | Input | Tables | Licence |
|---|---|---|---|
| `yarn ingest:police` | police.uk monthly archive (`/data/archive/latest.zip`), street CSVs of `metropolitan`, `city-of-london`, `btp`; API for neighbourhoods, boundaries and crime categories | `recent_area_counts` | OGL v3.0 |
| `yarn ingest:datastore` | London Datastore `recorded_crime_summary`, LSOA files | `datastore_resources`, `recent_lsoa_counts` (view `recent_lsoa_counts_full`) | OGL v2.0 |
| `yarn ingest:context` | LSOA 2021 boundaries (Datastore), ONS wards Dec 2024, IMD 2025 File 7 | `lsoa_context`, `boundary_files`; files `public/data/lsoa-2021.topo.json`, `public/data/wards-2024.topo.json` | OGL v2.0 / v3.0 |
| `yarn ingest:oldbailey` | Old Bailey Online XML 7.2 (figshare 4775434) | `historical_cases`, `historical_trials` | CC BY-NC 4.0 |
| `yarn ingest:petitions` | Digital Panopticon judges' reports (figshare 5712118) | `historical_petitions` | CC BY 4.0 |

### `recent_area_counts`

One row per (force, neighbourhood, street point, month, category) and per (force, neighbourhood, month, category). Columns: `id`, `level` (`street` / `neighbourhood`), `category` (police.uk slug), `month`, `lat`, `lon`, `location_name`, `count` (≥ 1), `force`, `neighbourhood`, provenance columns, the outcome groups `outcome_no_suspect`, `outcome_under_investigation`, `outcome_unable_to_prosecute`, `outcome_charged`, `outcome_out_of_court`, `outcome_other_organisation`, `outcome_unavailable`, `outcome_none` (they add up to `count`; anti-social behaviour is all `none`) and `outcome_as_of` (the release month). Street rows add up to neighbourhood totals.

### `historical_cases` and `historical_trials`

One case row per Old Bailey charge that could be placed on the map, and one trial row per trial with its full proceedings (`transcript_json`, `people_json`, `places_json`). Case columns include `verdict` (required), `defendant_name` (only for a guilty verdict), `location_raw`, `lat`, `lon`, `geocode_confidence` (`exact` / `street` / `area`), `geocode_source` (`policeuk` / `nominatim` / `text`), `summary` (the indictment wording, not AI) and `source_url` (required). There is no testimony excerpt and no AI summary.

### `recent_lsoa_counts`

Non-zero cells only (a missing cell in a covered month is 0): `lsoa_code`, `month`, `major_category`, `minor_category`, `minor_category_normalised`, `series_break`, `count`, `resource_id`. Provenance per file is in `datastore_resources`.

### `historical_petitions`

Every column of `dp_jrc_20171218.csv` in full, plus `trial_id` (nullable), `match_method`, `match_note` and provenance. `source_url` is the National Archives Discovery record.

## Rules

- Every case or trial has a non-empty `verdict` and `source_url`; every published row has `licence` and `attribution_text`.
- Names only on records older than 100 years (`src/lib/hundred-year-rule.ts`). No "concluded recent case" exception in code.
- A person found not guilty is never named as a defendant.
- Recent data is aggregate only: no names, no individual records. Stop-and-search is not ingested.
- Unknown categories, outcome wordings or columns fail the run; nothing is guessed.
- Join rates between LSOA sources must be at least 99.9%.
