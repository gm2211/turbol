#!/usr/bin/env bash
# Every production language's linter, plus the project rules (ast-grep for Scala/Python, ESLint
# no-restricted-syntax for TypeScript/Vue). Called by scripts/test-reports.sh, the pre-push hook
# (.githooks/pre-push) and the manual CI workflow. Exits non-zero on any finding.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

# deployment/digital-ocean, deployment/local and scripts/kube hold the retired DigitalOcean and
# Kubernetes tooling (the app deploys to Render); they are not linted until they are maintained again.
# formal/ holds Specify-managed scripts, refreshed by its upgrade command.
legacy='^(deployment/digital-ocean|deployment/local|scripts/kube|formal)/'

echo "-- shellcheck"
git ls-files '*.sh' | grep -Ev "$legacy" | xargs shellcheck -S warning

echo "-- ruff"
(cd data-pipeline && ruff check .)

echo "-- eslint (TypeScript, Vue)"
(cd frontend && npx eslint .)

echo "-- ast-grep project rules"
ast-grep test --skip-snapshot-tests
ast-grep scan --error

echo "-- scalafix, scalafmt (Scala)"
./sbtw -batch "scalafixAll --check" "scalafmtCheckAll"
