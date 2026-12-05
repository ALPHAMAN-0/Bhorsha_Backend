# Bhorsha Backend: documentation index

This folder documents the Bhorsha backend: the NestJS API in `bhorsha/`. The product-wide architecture (Architecture v3.1) stays in the root [README.md](../README.md). The code-level documentation below describes what the repository contains today.

## What each folder holds

| Folder or file | Contents |
|---|---|
| [architecture/README.md](architecture/README.md) | arc42 architecture documentation, one file per section (12 sections) |
| [adr/README.md](adr/README.md) | Architecture Decision Records: why the main technical choices were made |
| [adr/template.md](adr/template.md) | Blank ADR template for new decisions |
| [requirements/traceability-matrix.md](requirements/traceability-matrix.md) | Requirements traceability matrix: each requirement linked to its design, code and tests |

Existing documentation that this folder links to, and does not copy:

- `bhorsha/README.md`: quick start, environment variables, endpoint tables, troubleshooting.
- `bhorsha/doc/databaseSQL.md`: every table, constraint, trigger and transaction rule of the database.
- `bhorsha/doc/DEPLOY.md`: free hosting on Render and Neon.
- `bhorsha/doc/API-TESTING.md`: how to run the endpoint tests.
- `bhorsha/doc/Bhorsha.drawio` and `bhorsha/doc/Untitled Diagram.drawio`: draw.io diagrams kept by the team.

## Docs as code

These rules apply to every change in this repository.

1. Docs live in the repository, next to the code they describe. They are Markdown files with Mermaid diagrams.
2. A change to behaviour, structure, configuration or an API route changes the matching doc in the same pull request as the code.
3. A new architectural decision gets a new ADR in `docs/adr/`. An accepted ADR is never rewritten. To change a decision, write a new ADR that supersedes it and mark the old one as superseded.
4. Every new requirement gets a row in `docs/requirements/traceability-matrix.md`, with its design link, implementation path and test path.
5. Never write secrets, real credentials or personal data in the docs. Name environment variables, but do not copy their values.
6. Every file path written in backticks must exist in the repository.
