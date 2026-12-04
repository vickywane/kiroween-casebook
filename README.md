# Sherlock (Casebook)

Casebook is a map of crime in the City of London, then and now. It puts trials from the Old Bailey Proceedings (1674–1913) on the streets where they happened, next to today's police.uk crime counts for the same streets.

**Live app:** https://main.d2wt4ovblqt590.amplifyapp.com/

Built for the Kiroween 2026 hackathon (Resurrection category): it brings centuries-old court records back onto a modern map.

## What it does

- **Map of historic trials.** Each pin is an Old Bailey trial, placed from the street named in the transcript. Open a pin to see the charge, the verdict, the sentence, an extract from the trial record and a link to the original on Old Bailey Online.
- **Today's counts for the same streets.** police.uk street-level crime counts for the City of London Police, shown as plain area totals. There are no individual recent cases and no names.
- **Compare.** For one street, Old Bailey trials by decade beside the last year of police.uk counts, for the street itself and for one mile around it. The two sets count different things (trials then, recorded crimes now), and the app says so.
- **Nearby list.** Old Bailey cases near you or near the map centre, within a distance you choose.
- **Month filter.** Pick which month of police.uk counts the map shows.
- **Installable.** It is a PWA, so it can be added to a phone's home screen.

## Data rules

These rules come from [`.kiro/steering/tone-and-data-rules.md`](.kiro/steering/tone-and-data-rules.md). The ETL enforces them when it loads the data.

- **Two tones.** Historic cases get the casebook styling. Recent data is plain and factual, with no Halloween styling.
- **Every case shows its verdict.** A person found not guilty is never shown as the person who did it.
- **Every pin cites its source** and says how sure the location match is: exact place, street, or area.
- **100-year rule.** Names are shown only for cases more than 100 years old. Old Bailey data ends in 1913.
- **Content notes** appear on violent cases.

## How Kiro was used

- **Steering:** [`.kiro/steering/tone-and-data-rules.md`](.kiro/steering/tone-and-data-rules.md) sets the two-tone rule, the 100-year name rule and the verdict and source rules for every change.
- **Specs:** [`.kiro/specs/data-ingestion.md`](.kiro/specs/data-ingestion.md) and [`.kiro/specs/map-and-ui.md`](.kiro/specs/map-and-ui.md) describe the ETL and the map UI.
- **Hooks:** [`.kiro/hooks/validate-case-record.md`](.kiro/hooks/validate-case-record.md) checks case records against the verdict, source and 100-year rules.

## How it works

```
Old Bailey XML ─┐
                ├─ ETL scripts (scripts/) ─ SQLite build ─ DynamoDB table ─ Next.js API routes ─ map (PWA)
police.uk API ──┘
```

- The app never calls the upstream sources while someone is browsing. The ETL downloads each source, applies the data rules once, places records on the map and builds a SQLite database.
- `yarn load:dynamo` loads that build into a new DynamoDB table, one table per build. The app reads it through three API routes:
  - `/api/area/[cell]`: Old Bailey cases and police.uk counts for one map square (geohash).
  - `/api/compare/[street]`: the Compare figures for one street.
  - `/api/build`: the current data build id, so clients drop squares cached from an older build.
- Old Bailey place names are matched to locations with Nominatim (OpenStreetMap). The answers are cached in [`scripts/oldbailey/geocode-cache.json`](scripts/oldbailey/geocode-cache.json), so a rebuild needs no new lookups.

More detail: [docs/architecture.md](docs/architecture.md). That document also covers the planned AWS pipeline, which is not built yet.

## Run it locally

Needs Node 22 or later and Yarn 4 (`corepack enable`).

```bash
yarn install
```

Create `.env.local`:

| Variable | Purpose |
|---|---|
| `CASEBOOK_TABLE` | DynamoDB table to read, e.g. `casebook-v3` |
| `CASEBOOK_AWS_REGION` | Region of that table (default `us-east-1`) |
| `CASEBOOK_AWS_KEY_ID`, `CASEBOOK_AWS_SECRET` | Read-only AWS keys. Leave them out to use your local AWS profile |
| `NEXT_PUBLIC_STADIA_API_KEY` | Stadia Maps key for the base map. Not needed on localhost; a deployed site needs it or the map is blank |

```bash
yarn dev
```

Then open http://localhost:3000.

### Rebuild the data

```bash
yarn ingest:police        # police.uk bulk archive: Met, City and BTP, last 36 months, with outcomes
yarn ingest:datastore     # London Datastore: Met crime by LSOA and month, 2010 onwards
yarn ingest:context       # LSOA 2021 and ward boundaries (public/data), IMD 2025
yarn ingest:oldbailey     # Old Bailey XML → historical_cases, historical_trials (needs ingest:police first)
yarn ingest:petitions     # Digital Panopticon judges' reports, linked to trials (needs ingest:oldbailey)
yarn load:dynamo --dry-run # build and check every DynamoDB item
yarn test:etl             # ETL tests
yarn check:upstream       # read-only: is there a newer release of any source?
```

Every ingest also runs with `--offline` to rebuild from `data/raw` only. Big runs need more memory: `NODE_OPTIONS=--max-old-space-size=7000 yarn ingest:oldbailey`.

`data/` is generated and ignored by git.

## Licences and credits

The code in this repository is under the [MIT License](LICENSE). The data keeps its own licence:

| Source | Licence |
|---|---|
| [Old Bailey Proceedings Online](https://www.oldbaileyonline.org/), 1674–1913, XML edition ([figshare 4775434](https://figshare.shef.ac.uk/articles/dataset/Old_Bailey_Online_XML_Data/4775434)) | CC BY-NC 4.0: non-commercial use only, credit required |
| [police.uk](https://data.police.uk/) street-level crime and outcomes (monthly archive) | Open Government Licence v3.0 |
| [London Datastore](https://data.london.gov.uk/dataset/recorded_crime_summary): MPS Recorded Crime, Geographic Breakdown | Open Government Licence v2.0 |
| [London Datastore](https://data.london.gov.uk/dataset/statistical-gis-boundary-files-london): LSOA 2021 boundaries | Open Government Licence v2.0. Contains National Statistics and OS data © Crown copyright |
| [ONS](https://geoportal.statistics.gov.uk/): Wards (December 2024) boundaries | Open Government Licence v3.0. Contains OS data © Crown copyright |
| [English indices of deprivation 2025](https://www.gov.uk/government/statistics/english-indices-of-deprivation-2025) (MHCLG) | Open Government Licence v3.0 |
| [Digital Panopticon](https://doi.org/10.15131/shef.data.5712118.v1): Judges' Reports on Criminals convicted at the Old Bailey, 1784–1827 | CC BY 4.0. Original records: The National Archives, HO 47 |
| Map data © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors, tiles by [Stadia Maps](https://stadiamaps.com/) | ODbL / Stadia terms |
| Geocoding by [Nominatim](https://nominatim.org/) | ODbL |

Because the Old Bailey data is CC BY-NC, Sherlock as a whole, with its data, is non-commercial.
