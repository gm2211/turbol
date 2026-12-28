#!/usr/bin/env bash
# Runs every native test suite and linter, and writes the JUnit reports the Specify gate reads
# (formal/specify.json testReports). Then runs the gate against a target ref.
#
#   scripts/test-reports.sh                 # tests + linters, reports in reports/
#   scripts/test-reports.sh --gate develop  # ...then ./formal/specify gate --base origin/develop --no-cache
#
# The pre-push hook (.githooks/pre-push) and the manual CI workflow call this script.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$root"
mkdir -p reports
rm -f reports/backend.xml reports/frontend.xml reports/data-pipeline.xml

echo "== linters"
bash scripts/lint.sh

echo "== backend (sbt)"
rm -rf backend/target/test-reports
./sbtw -batch "backend/test" || status=$?
python3 scripts/merge_junit.py backend/target/test-reports reports/backend.xml

echo "== frontend (vitest)"
(cd frontend && npx vitest run --reporter=default --reporter=junit --outputFile.junit=../reports/frontend.xml) ||
  status=$?

echo "== data-pipeline (pytest)"
# One BLAS thread: the severity-model tests take minutes with default threading on a loaded machine.
(cd data-pipeline && OMP_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1 uv run --group train pytest -q \
  --junitxml=../reports/data-pipeline.xml) || status=$?

if [ "${status:-0}" -ne 0 ]; then
  echo "a test suite failed (exit ${status})" >&2
  exit "$status"
fi

if [ "${1:-}" = "--gate" ]; then
  ./formal/specify gate --base "origin/${2:-develop}" --no-cache
fi
