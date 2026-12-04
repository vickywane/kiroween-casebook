# Architecture: data pipeline

> **Status:** the police.uk pipeline for the City of London Police runs locally (see [Running the ETL locally](#running-the-etl-locally)). Everything else in this document, including the AWS deployment, is the agreed design but not built yet. The app still reads mock data (`src/lib/mock-data.ts`), not the database.

Sherlock never queries the upstream data sources while a user is browsing. A pipeline downloads each source, applies the data rules once, enriches the records (geocoding, AI summaries) and publishes a read-only database. The Next.js API routes only ever read from that database.

Why not query the sources live:

- **Rate limits.** The public Nominatim instance allows at most 1 request per second and forbids bulk geocoding. A single map view could need dozens of lookups.
- **Rules in one place.** The 100-year name rule and "every case has a verdict and a source" are enforced at ingest and backed by database constraints, not re-checked on every request.
- **Joins and aggregates.** Then & Now compares historic and modern counts for an area, which needs data from several sources in one indexed store.
- **Cost and consistency.** AI summaries are generated once, reviewed and stored, not paid for on every page view.
- **Offline PWA.** Stable responses can be cached by the service worker.

## Overview

```mermaid
flowchart LR
  subgraph Sources
    OB[Old Bailey XML / API]
    PU[police.uk CSV + API]
    MOJ[MoJ Outcomes by Offence]
    MPS[London Datastore MPS counts]
    FCL[Find Case Law]
    WD[Wikidata]
  end

  subgraph AWS["AWS (eu-west-2)"]
    RAW[(S3 raw/)]
    ETL[Step Functions + ECS Fargate tasks]
    NOM[Nominatim, throttled]
    BR[Bedrock batch inference]
    CLEAN[(S3 clean/)]
    PUB[(S3 published/sherlock.db)]
  end

  subgraph App["Netlify"]
    BUILD[Build step pulls sherlock.db]
    API[Next.js API routes]
    PWA[PWA client + service worker]
  end

  OB & PU & MOJ & MPS & WD --> RAW --> ETL
  ETL <--> NOM
  ETL <--> BR
  ETL --> CLEAN --> PUB --> BUILD --> API --> PWA
  FCL -. metadata only .-> RAW
  API -. single judgment on demand .-> FCL
```

## Sources and how each is handled

| Source | Strategy | Refresh | Licence | Known limits |
|---|---|---|---|---|
| police.uk monthly bulk archive: street crimes with last outcome (Metropolitan, City of London, British Transport Police) | `yarn ingest:police`. Only the street CSVs are read, by HTTP range requests, from the ~1.7 GB `latest.zip`. Crimes are owned by the Met or City neighbourhood whose boundary contains them, counted per street and neighbourhood, with outcome groups | Monthly, after each release. A release replaces every month it holds; months that leave the 36-month window are kept | Open Government Licence v3.0 | 36 months only. BTP publishes only 2023-10..2025-01 (later months are "not published", never zero). Met "Criminal damage and arson" drops by about 95% from 2026-05 (see below). No court verdicts: "Awaiting court outcome" is the last state |
| London Datastore: MPS Recorded Crime, Geographic Breakdown (LSOA level) | `yarn ingest:datastore`. Every run lists the dataset's resources, reads each LSOA file's header to learn its real months, and takes the newest file per month. Stub months lose to a full copy | Monthly | Open Government Licence v2.0 | Met only. Newer files also list City of London LSOAs with Met-recorded crimes only; those rows are left out. Category wording changes over time (burglary especially): trends are reliable at major-category level |
| LSOA 2021 boundaries (London Datastore), wards December 2024 (ONS), IMD 2025 File 7 (GOV.UK) | `yarn ingest:context`. Boundaries reprojected from British National Grid, merged, simplified with shared borders kept (TopoJSON) into `public/data/`. IMD rank, decile and population per LSOA | When a new release appears (`yarn check:upstream`) | OGL v2.0 (LSOA), OGL v3.0 (wards, IMD) | IMD is plain context in the recent tone only. It is never combined with crime into a score, and the IoD Crime domain is not stored |
| Old Bailey Proceedings, 1674–1913 | `yarn ingest:oldbailey` from the XML dump. Places from the XML's crime locations; after about 1834 (no location markup) from the indictment wording only | One-off; rebuild when transform code changes | CC BY-NC 4.0 (confirmed in the figshare record and the dump's `licence.txt`). Non-commercial use only, credit required | Most place names are not yet geocoded (Nominatim, 1 request per second; `--max-queries all` resumes where the cache stops) |
| Digital Panopticon: Judges' Reports on Criminals convicted at the Old Bailey, 1784–1827 (figshare 5712118) | `yarn ingest:petitions`. Every column kept; linked to an Old Bailey trial by exact date, then by session, when the surname and a compatible given name match one named defendant (name or alias), with the method recorded. Ambiguous matches, and surname matches whose given name differs (usually a relative, co-defendant or the victim), stay unlinked | One-off (figshare v1) | CC BY 4.0 | 297 reports have no trial date. Two upstream rows have unquoted commas in `additional_info`; they are repaired by rejoining that one column |
| Find Case Law (The National Archives) | **Metadata only** (citation, URL, court, date). Judgment text is fetched on demand and cached briefly | On demand | Open Justice Licence v2.0. Bulk processing or AI summarising of judgments needs TNA's free computational-analysis licence first | Not built |

Sources we deliberately do not use:

- **police.uk stop-and-search.** It is missing most Met months (33 of 36 in the 2026-09 archive) and records each person's ethnicity, age and gender. That fails the respect rules, so it is never downloaded.
- London Lives 1690–1800 (no verdict markup), Digital Panopticon record linkages (not deposited yet), the Habitual Criminals Register (descriptions of individuals), DP Calendars of Prisoners (every place is a courthouse), Wikidata (no verdicts), TNA Discovery (no places; used only for source links), Home Office recorded-crime tables (coarser than the Datastore), and the LSE Booth maps (no licence stated).
- Court hearing lists (they name people in cases that haven't concluded), news sites, Wikipedia article text, and crowd-sourced crime maps. None are primary records.

### police.uk outcome groups

`scripts/policeuk/outcomes.ts` maps each outcome wording to one group, and a run fails on any wording not in the table. Three values were found in the 2023-10..2026-09 archive beyond the starting table, and need the owner's review:

| Wording | Group | Rows (Met + City + BTP, 36 months) |
|---|---|---|
| Status update unavailable | `unavailable` (new group) | 146,523 |
| Court result unavailable | `unavailable` (new group) | 105,377 |
| Offender given a drugs possession warning | `out_of_court` | 207 |

Outcomes are each crime's "Last outcome category" in the release named by `outcome_as_of`. Recent months are mostly "Under investigation", so outcome shares for the latest three months should be held back or flagged in the UI.

### Known upstream issues (recorded, never fixed)

- **Met criminal damage.** police.uk Met "Criminal damage and arson" is 4,300 in 2026-04, then 221, 215, 245, 239 and 207 for 2026-05..2026-09, while the Datastore has about 4,500 a month for the same months (ratio 0.05). Earlier months match within about 3%.
- **Duplicate crime IDs.** Up to about 3,500 a month (2023-10..2024-02). A repeat with the same crime type is one crime listed twice: it is counted once, and a real outcome replaces "Status update unavailable", "Court result unavailable" or a blank one (between two real outcomes the first is kept). A repeat under another crime type is a second offence in the same incident (often shoplifting or public order with violence) and is counted; this brings police.uk closer to the London Datastore totals. The report gives `duplicates_identical`, `duplicates_differing`, `duplicates_outcome_upgraded` and `same_id_other_type` per month.
- **Missing locations.** 7,182 Met rows in 2023-10 have no coordinates; later months have under 100.
- **Crimes without an ID.** Besides all anti-social behaviour, about 55,000 crimes over 36 months have an empty Crime ID, so they can't be de-duplicated. They are counted.

## Pipeline stages

Each source goes through three stages, stored under separate S3 prefixes:

1. **Raw** (`s3://…/raw/<source>/<retrieved_at>/`): downloaded files kept unchanged. The bucket is versioned, so any published row can be traced back to the exact file it came from.
2. **Clean** (`s3://…/clean/<source>/`): parsed, normalised and validated. Data rules are applied here (see below). Geocoding and AI summaries are added in this stage. Records that fail a rule are written to a rejects file with the reason, not silently dropped.
3. **Published** (`s3://…/published/sherlock-<version>.db`): a single SQLite file built from the clean stage, with indexes. This is the only thing the app reads.

Changing a rule re-runs the clean and publish stages only, without downloading everything again.

## Data rules enforced at ingest

These come from `.kiro/steering/tone-and-data-rules.md` and are checked in the transforms, then repeated as `CHECK` / `NOT NULL` constraints in the published schema:

- Every case has a non-empty `verdict` and `source_url`; every row has `licence` and `attribution_text`.
- Names are allowed only on records older than 100 years. The cutoff lives in `src/lib/hundred-year-rule.ts` and is used by the schema, the DynamoDB loader and the Kiro hook. The steering file's "concluded recent case" exception is **not** in code: no source we use can prove a recent case concluded.
- An acquitted person is never stored or shown as a perpetrator.
- Every geocoded point stores its confidence: `exact`, `street` or `area`. A place read from indictment wording is at best `street`, and a parish is `area`.
- Recent data (police.uk, Datastore, outcomes, IMD) is aggregate only.

## Provenance on every row

Every table that holds a record from outside carries:

| Column | Purpose |
|---|---|
| `source` | e.g. `oldbailey`, `policeuk`, `findcaselaw` |
| `source_id` | Trial reference, police.uk crime ID or neutral citation |
| `source_url` | Link to the exact record |
| `licence`, `attribution_text` | Shown in the UI's source row |
| `retrieved_at` | When the raw file was downloaded |
| `upstream_version` | Release, ETag or file hash of the raw input |
| `transform_version` | Git SHA of the ETL code that produced the row |

AI summaries also store `model_id`, `prompt_version`, `generated_at` and `reviewed` (whether a person checked it). The UI labels them as AI-written.

## Refresh and removal

Court records and police outcomes change after publication: judgments are anonymised or withdrawn, and police.uk revises outcomes months later. A copy that never re-syncs could keep showing something the official source has removed, so:

- A scheduled job re-checks upstream IDs on every refresh. Records that have disappeared upstream are removed from the next published database, and the removal is logged.
- Find Case Law judgment text is never bulk-stored, so a withdrawn judgment stops appearing as soon as the on-demand fetch fails.
- The UI shows "source checked on …" from `retrieved_at`.

## AWS stack

The pipeline runs on AWS. The frontend stays on Netlify.

| Need | Service | Notes |
|---|---|---|
| Raw, clean and published storage | **Amazon S3** (versioned bucket, region eu-west-2) | Lifecycle rule moves old raw files to cheaper storage |
| Orchestration | **AWS Step Functions** | One state machine per source: download → clean → enrich → publish |
| ETL compute | **ECS Fargate** tasks running the same TypeScript scripts as local dev (`scripts/ingest-*.ts`) | Fargate rather than Lambda because geocoding at 1 request per second and parsing the Old Bailey dump exceed Lambda's 15-minute limit |
| Scheduling | **Amazon EventBridge Scheduler** | Monthly for police.uk and the London counts; quarterly for MoJ |
| AI summaries | **Amazon Bedrock**, using batch inference for the one-off Old Bailey run | Batch jobs are cheaper than per-request calls for bulk work. Bedrock is the only AI provider allowed by the steering rules |
| Geocoding | **Nominatim**, called only from the ETL, throttled to 1 request per second with a project User-Agent | Place strings are de-duplicated first, so each unique place is looked up once. For a large run, self-host Nominatim on a temporary EC2 instance instead of using the public service |
| Logs and run reports | **Amazon CloudWatch**, plus a per-run data-quality report (rows in, rows rejected and why) written to S3 | |
| Infrastructure as code | **AWS CDK** (TypeScript) | Same language as the app |

### Serving the data

The published database is a read-only SQLite file, which matches the existing spec and keeps hosting free of a database server:

- The Netlify build step downloads the latest `published/sherlock-<version>.db` from S3 using a read-only IAM user, and bundles it with the Next.js API routes.
- Map queries use an R*Tree spatial index; search uses SQLite FTS5; Then & Now reads pre-computed aggregate tables.
- A new data release means a new Netlify deploy, so the data version and the app version always match.

**When to move off SQLite:** if the file grows too large to bundle with the serverless functions, or the app ever needs to write data (saved cases synced across devices, corrections from users), move the published stage to **Aurora Serverless v2 for PostgreSQL with PostGIS**, reached from Netlify through the RDS Data API. The pipeline stays the same; only the publish step changes.

## Running the ETL locally

Order: `ingest:police` → `ingest:datastore` → `ingest:context` → `ingest:oldbailey` → `ingest:petitions` → `load:dynamo --dry-run`. Each writes `data/reports/<source>-<timestamp>.json` and an `ingest_runs` row, and each rebuilds from `data/raw` with `--offline`.

| Command | Notes |
|---|---|
| `yarn ingest:police` | Archive path (default). `--verify-parity 2026-09` compares City counts with the API path and stops on any gap. `--source api` keeps the old polygon-query path |
| `yarn ingest:datastore` | `--refresh` re-reads the dataset listing |
| `yarn ingest:context` | `--budget <bytes>` sets the gzip budget per boundary file (default 2 MB) |
| `yarn ingest:oldbailey` | `--max-queries all` geocodes every remaining place name, 1 request per second, saving the cache every 25 lookups |
| `yarn ingest:petitions` | Needs `historical_trials` |
| `yarn check:upstream` | Read-only check for newer releases |
| `yarn test:etl` | Transform tests with small committed fixtures; no network |

### police.uk archive path

- Street rows are keyed by `policeuk:street:<month>:<force>:<lat 6dp>,<lon 6dp>:<location slug>:<category>`, because the CSVs have no police.uk street ID. Neighbourhood rows keep `policeuk:neighbourhood:<month>:<force>:<neighbourhood>:<category>`.
- A crime is owned by a neighbourhood of its own force when one contains it, else by the other force's (counted as `owned_by_other_force`). Crimes in no Met or City neighbourhood are `unowned` and reported, never moved to the nearest one. BTP's national file is cut to London's neighbourhoods.
- CSV crime types become API slugs through `GET /api/crime-categories?date=<month>` (saved in raw); an unmapped type fails the run.

### Parity with the API path (City of London, 2026-09)

`--verify-parity 2026-09` **fails**, and the run stops as designed: API 680 crimes against archive 637 for `force = city-of-london`, in 22 neighbourhood × category cells. The 43 crimes are Met-reported crimes inside City boundaries. The API has no force field, so the API path labels them City; the archive keeps them as `metropolitan` in the City neighbourhood. Counting City plus Met crimes in City neighbourhoods leaves one difference: one Met shoplifting crime on an overlapping border goes to a Met neighbourhood. The report lists every crime ID. The owner decides which attribution the app should show.

