---
status: accepted
date: 2026-12-05
decision-makers: project maintainers
---

# Use Markdown Architectural Decision Records

## Context and Problem Statement

The backend makes several technical choices that shape the code: the framework, the database approach, how concurrency is handled, how users are authenticated, how money is stored and how the API responds. The reasons for these choices were spread across the product README, the database notes and the code comments. Future contributors could not easily see which choices are settled and which are open. How should decisions be recorded so they stay next to the code and are easy to review?

## Decision Drivers

* Decisions must sit in the repository, next to the code they describe.
* Each record needs a status, a date and the options that were considered.
* The format must be plain text that any reviewer can read in a diff.

## Considered Options

* MADR 4.0 Markdown records in `docs/04-adr/`
* Nygard-style Markdown records (the earlier format of this folder)
* A wiki page outside the repository
* No written records

## Decision Outcome

Chosen option: "MADR 4.0 Markdown records in `docs/04-adr/`", because it is plain Markdown that lives in the repository, is reviewed with the code, and has a known structure that records the options and trade-offs, not only the result.

### Consequences

* Good, because every significant decision has a dated, reviewable record.
* Good, because new contributors can read why the design is the way it is.
* Good, because the MADR sections (options, pros and cons, confirmation) make the trade-offs visible.
* Bad, because each significant change needs a short extra document.

### Confirmation

The [ADR index](README.md) lists every record. A change that alters the architecture comes with a new ADR in the same commit (or pull request) as the code change. Review checks this; no tool does.

## Pros and Cons of the Options

### Nygard-style Markdown records

* Good, because the format is short: context, decision, consequences.
* Bad, because it has no standard place for the options that were rejected, and no status or date fields in the front matter.

### A wiki page outside the repository

* Good, because it is easy to edit.
* Bad, because it drifts from the code and is not reviewed with code changes (inferred).

### No written records

* Good, because nothing needs writing.
* Bad, because the reasons for the design stay in people's heads, and the course team and markers cannot check them.

## More Information

This record replaces the 2026-12-05 Nygard-format record `0001-record-architecture-decisions.md`, which was written on the same day, in the same folder. The file was renamed and its content converted. Decisions 0002 to 0007 were backfilled from the code on 2026-12-05 and converted to MADR on 2026-12-06. Evidence: `docs/04-adr/README.md`, `docs/04-adr/template.md`, `docs/02-arc42/09-architecture-decisions.md`. MADR: https://adr.github.io/madr/
