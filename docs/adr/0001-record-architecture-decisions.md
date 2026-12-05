# ADR-0001: Record architecture decisions

**Date**: 2026-12-05
**Status**: accepted
**Deciders**: repository maintainers
**Backfilled**: yes, reconstructed from the code on 2026-12-05. The original decision date is unknown; 2026-12-05 is the date this record was written.

## Context

The backend makes several technical choices that shape the code: the framework, the database approach, how concurrency is handled, how users are authenticated, and how money is stored. The reasons for these choices are spread across the product README, the database notes and the code comments. Future contributors cannot easily see which choices are settled and which are open.

## Decision

We record each significant architecture decision as a short Markdown file in `docs/adr/`, using the Nygard format. Files are numbered in order and named NNNN-kebab-case-title.md. An accepted record is never rewritten. A later decision supersedes it with a new record.

## Alternatives Considered

### Alternative 1: Keep decisions only in the product README

- **Pros**: One place to read. Already exists in `README.md` section 5.
- **Cons**: The table there is long and covers the whole product, not the code that exists now. Some entries describe features that are not built.
- **Why not**: The product README describes the target design. Code-level decisions need their own record, with a status and the evidence in the code. The product table stays as it is. (inferred)

### Alternative 2: Use a wiki outside the repository

- **Pros**: Easy to edit.
- **Cons**: Drifts from the code. Not reviewed with code changes.
- **Why not**: The docs-as-code rule requires that decisions change in the same pull request as the code. (inferred)

## Consequences

### Positive

- Decisions are reviewed like code and sit next to it.
- Each decision has a status, so readers can tell what is settled.

### Negative

- Writing a record takes time on each significant change.
- Two numbering schemes exist for a while: the product table (ADR-001 to ADR-027) and these records (0001 onward).

### Risks

- Records can go stale if a pull request changes a decision without a new record. The reviewer should check for this.
