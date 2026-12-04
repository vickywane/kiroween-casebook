---
inclusion: manual
---

# Refresh the police.uk release

Kiro's v1 hook schema has no manual trigger, so this on-demand workflow is a
manually included steering file: run it as `/refresh-police-release`.

1. Run `yarn ingest:police --source archive`.
2. Run `yarn load:dynamo --dry-run`.
3. Summarise the new `data/reports/policeuk-*.json` against the previous one: release month, months added, rejects by reason, duplicate IDs, unowned crimes.

Never run `load:dynamo` without `--dry-run`, never pass `--create`, and never touch AWS in this workflow.
