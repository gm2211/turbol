# edr-model-preview Specification

## Purpose

EDR model preview. A local-only way to see what the app would draw if GTG's raw EDR were first
mapped through a model trained against PIREPs (data-pipeline/models/edr_remap.json, a lookup table
from raw EDR to PIREP-calibrated EDR per altitude, one table for the nowcast and one for the
forecast). The owner wants to research whether this is a better predictor of PIREPs, and to preview
the redrawn volumes locally before anything reaches production. It is switched on by the
TURBOL_EDR_MODEL environment variable, which names the JSON file, and is off unless set. Nothing in
the deployment sets it.

## Requirements

### Requirement: Edr model preview redraws everything

With TURBOL_EDR_MODEL set to a valid model file, the backend draws everything from the remapped EDR
instead of the raw GTG EDR: the map tiles, the 3D view's volume voxels, the column and point
lookups, route analysis and Flight Packs. The remap is applied to nowcast and forecast frames only;
the coarse global layer is left as it is. The table is interpolated linearly between the two nearest
altitudes of the model (and held constant above and below them), missing values stay missing, and
the files cached on disk stay raw so switching the model on or off needs no re-download.

Source: "I'd like to research if the approach is a better piedictor of pireps + I'd like to be able
to redraw the edr volumes (maybe we need another model) and preview those locally" (Giulio,
2026-12-04)

Legacy id: `edr-model-preview-redraws-everything`

- Implementation: backend/src/main/scala/com/gm2211/turbol/turbulence/EdrModel.scala
- Implementation: backend/src/main/scala/com/gm2211/turbol/turbulence/TurbulenceDataUpdater.scala
- Test-source: backend/src/test/scala/com/gm2211/turbol/turbulence/EdrPreviewTest.scala
- Test-source: backend/src/test/scala/com/gm2211/turbol/turbulence/EdrModelTest.scala
- Test-source: backend/src/test/scala/com/gm2211/turbol/turbulence/TurbulenceDataUpdaterTest.scala
- Formal: none (a per-value table remap applied where frames are loaded; arithmetic and data flow, covered by tests)
- Verify: test edr-model-preview/edr-model-preview-redraws-everything:

### Requirement: Edr model preview off by default

With TURBOL_EDR_MODEL unset or empty the backend behaves exactly as it did before the preview
existed: the same frame ids, tiles, volumes, lookups and status output, byte for byte. Production
never sets it, so it is unchanged.

Source: "I'd like to research if the approach is a better piedictor of pireps + I'd like to be able
to redraw the edr volumes (maybe we need another model) and preview those locally" (Giulio,
2026-12-04)

Legacy id: `edr-model-preview-off-by-default`

- Implementation: backend/src/main/scala/com/gm2211/turbol/turbulence/EdrModel.scala
- Test-source: backend/src/test/scala/com/gm2211/turbol/turbulence/EdrPreviewTest.scala
- Test-source: backend/src/test/scala/com/gm2211/turbol/turbulence/EdrModelTest.scala
- Formal: none (a start-up configuration flag)
- Verify: test edr-model-preview/edr-model-preview-off-by-default:

### Requirement: Edr model preview fails fast

If TURBOL_EDR_MODEL is set but the file is missing, unreadable or invalid (wrong version, altitudes
not ascending, a table row of the wrong length, not non-decreasing or out of range, a missing
nowcast or forecast table), the backend refuses to start and says which check failed. It never
silently runs without the model.

Source: "I'd like to research if the approach is a better piedictor of pireps + I'd like to be able
to redraw the edr volumes (maybe we need another model) and preview those locally" (Giulio,
2026-12-04)

Legacy id: `edr-model-preview-fails-fast`

- Implementation: backend/src/main/scala/com/gm2211/turbol/turbulence/EdrModel.scala
- Test-source: backend/src/test/scala/com/gm2211/turbol/turbulence/EdrPreviewTest.scala
- Test-source: backend/src/test/scala/com/gm2211/turbol/turbulence/EdrModelTest.scala
- Formal: none (one-time input validation at start-up)
- Verify: test edr-model-preview/edr-model-preview-fails-fast:

### Requirement: Edr model preview caches never mix

Frame ids are cache keys that live forever in the browser, in TURBOL_TILE_DIR and in nginx. While a
model is on, the id of every nowcast and forecast frame carries a short hash of the model file, so
remapped tiles and volumes are never served or stored under a raw frame's id, nor under another
model's. Global frames keep their ids.

Source: "I'd like to research if the approach is a better piedictor of pireps + I'd like to be able
to redraw the edr volumes (maybe we need another model) and preview those locally" (Giulio,
2026-12-04)

Legacy id: `edr-model-preview-caches-never-mix`

- Implementation: backend/src/main/scala/com/gm2211/turbol/turbulence/EdrModel.scala
- Implementation: backend/src/main/scala/com/gm2211/turbol/turbulence/EdrFrame.scala
- Test-source: backend/src/test/scala/com/gm2211/turbol/turbulence/EdrPreviewTest.scala
- Test-source: backend/src/test/scala/com/gm2211/turbol/turbulence/EdrModelTest.scala
- Formal: quint formal/models/edrCacheKeys.qnt neverMixed main=edrCacheKeys
- Formal: quint formal/models/edrCacheKeys.qnt neverMixed main=edrCacheKeysUntagged expect=fails
- Verify: test edr-model-preview/edr-model-preview-caches-never-mix:

### Requirement: Edr model preview status

/api/turbulence/status names the active model (its name and when it was trained) while one is on,
and is unchanged when none is.

Source: "I'd like to research if the approach is a better piedictor of pireps + I'd like to be able
to redraw the edr volumes (maybe we need another model) and preview those locally" (Giulio,
2026-12-04)

Legacy id: `edr-model-preview-status`

- Implementation: backend/src/main/scala/com/gm2211/turbol/endpoints/TurbulenceEndpoint.scala
- Test-source: backend/src/test/scala/com/gm2211/turbol/turbulence/EdrPreviewTest.scala
- Formal: none (a read-only status field)
- Verify: test edr-model-preview/edr-model-preview-status:

### Requirement: Edr model preview local run

`TURBOL_EDR_MODEL=data-pipeline/models/edr_remap.json ./run.sh` runs the whole local stack with the
model on, and dev/README.md says how to compare it with the raw view.

Source: "I'd like to research if the approach is a better piedictor of pireps + I'd like to be able
to redraw the edr volumes (maybe we need another model) and preview those locally" (Giulio,
2026-12-04)

Legacy id: `edr-model-preview-local-run`

- Implementation: run.sh
- Implementation: dev/run-backend.sh
- Implementation: dev/README.md
- Test-source: backend/src/test/scala/com/gm2211/turbol/turbulence/EdrPreviewTest.scala
- Formal: none (a launch script passing an environment variable through)
- Verify: test edr-model-preview/edr-model-preview-local-run:
