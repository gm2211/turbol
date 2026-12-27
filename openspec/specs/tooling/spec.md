# tooling Specification

## Purpose

Checks that run before code leaves the machine. CI runs only on manual dispatch
(deployment/ci-disabled), so linters, native tests and the Specify gate run locally, from one script
a pre-push hook calls.

## Requirements

### Requirement: Checks run before push

Before a push, `scripts/test-reports.sh` runs every production language's linter and the project
lint rules (`scripts/lint.sh`: ShellCheck, Ruff, ESLint, ast-grep, Scalafix and scalafmt), then the
backend, frontend and data-pipeline test suites, writing one JUnit report per suite under `reports/`
where `formal/specify.json` points the Specify gate, and with `--gate` runs the gate against the
target branch. `.githooks/pre-push` calls it. Any finding or failing suite stops the push.

Details: sbt writes one JUnit file per suite; `scripts/merge_junit.py` combines them into
`reports/backend.xml` because the gate reads one file per configured report. The gate's policy
starts at warn and is ratcheted toward strict as debt is paid down; it is never loosened below its
recorded floor.

Source: "Projects get the spec migration, models, invariants and linters. The gate reports problems
but doesn't block." and "how do we ratchet it up so we can have strict everywhere?" (Giulio,
decision card, 2026-12-26)

- Implementation: scripts/test-reports.sh
- Implementation: scripts/lint.sh
- Implementation: scripts/merge_junit.py
- Implementation: project/plugins.sbt
- Implementation: frontend/eslint.config.ts
- Test-source: frontend/src/__tests__/tooling.spec.ts
- Test-source: frontend/src/__tests__/lintRules.spec.ts
- Formal: none (a linear script pipeline; covered by tests that run the real scripts)
- Verify: test tooling/checks-run-before-push:
