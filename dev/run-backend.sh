#!/usr/bin/env bash
# Build and run the backend against the local Postgres from docker-compose.yml.
# Turbulence data is cached under var/data/turbulence (override with TURBOL_DATA_DIR).
# TURBOL_EDR_MODEL=<json> redraws the EDR through a model's lookup table (local preview only).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"

# TURBOL_EDR_MODEL (local model preview, see dev/README.md): a relative path names a file under the repo root, or else
# under the directory this was started from. Resolved here so it still points at the file after the cd below.
if [ -n "${TURBOL_EDR_MODEL:-}" ]; then
  case "$TURBOL_EDR_MODEL" in
    /*) ;;
    *) if [ -f "$PWD/$TURBOL_EDR_MODEL" ]; then TURBOL_EDR_MODEL="$PWD/$TURBOL_EDR_MODEL"
       elif [ -f "$ROOT/$TURBOL_EDR_MODEL" ]; then TURBOL_EDR_MODEL="$ROOT/$TURBOL_EDR_MODEL"; fi ;;
  esac
  if [ ! -f "$TURBOL_EDR_MODEL" ]; then
    echo "TURBOL_EDR_MODEL=$TURBOL_EDR_MODEL: no such file (relative paths are tried from the current directory, then the repo root)." >&2
    exit 1
  fi
  export TURBOL_EDR_MODEL
  echo "==> EDR model preview: drawing turbulence through $TURBOL_EDR_MODEL"
fi
cd "$ROOT"
${SBT:-sbt} backend/stage
export INSTALL_CONFIG_OVERRIDES_PATH="$PWD/dev/conf/install.yml"
export RUNTIME_CONFIG_OVERRIDES_PATH="$PWD/dev/conf/runtime.yml"
export APP_SECRETS_PATH="$PWD/dev/conf/dev-secrets.yml"
export TURBOL_DATA_DIR="${TURBOL_DATA_DIR:-$PWD/var/data/turbulence}"
exec backend/target/universal/stage/bin/backend "$@"
