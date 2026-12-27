# categories Specification

## Purpose

Turbulence categories. EDR maps to Smooth, Light, Moderate, Severe or Extreme. How strongly an
aircraft feels a given EDR depends on its wing loading (or, when the type is unknown, its weight
class), applied as a factor on the EDR.

## Requirements

### Requirement: Medium thresholds calibrated

For medium aircraft, Light starts at EDR 0.12, Moderate at 0.14, Severe at 0.44 and Extreme at 0.79.

Details: Light and Moderate were recalibrated against 2,230 PIREPs for the 3 km grid
(data-pipeline/calibrate.py). Severe and Extreme come from the GTGN User Guide, Figure 2.

Legacy id: `medium-thresholds-calibrated`

- Implementation: backend/src/main/scala/com/gm2211/turbol/turbulence/AircraftResponse.scala
- Implementation: backend/src/main/scala/com/gm2211/turbol/turbulence/TurbulenceCategory.scala
- Test-source: backend/src/test/scala/com/gm2211/turbol/turbulence/CategoriesTest.scala
- Formal: none (constant thresholds, checked at their boundaries)
- Verify: test categories/medium-thresholds-calibrated:

### Requirement: Class specific thresholds

An aircraft whose type has no wing-loading data feels EDR scaled by its weight class: 1.25 for
Light, 1.0 for Medium, 0.8 for Heavy.

Details: These are the ratios the earlier per-class thresholds (the GTGN guide's light and heavy
values under the same calibration) had against medium, so unknown types classify as before. The
per-class thresholds /status reports are the medium thresholds divided by these factors.

Legacy id: `class-specific-thresholds`

- Implementation: backend/src/main/scala/com/gm2211/turbol/turbulence/AircraftResponse.scala
- Implementation: backend/src/main/scala/com/gm2211/turbol/endpoints/TurbulenceEndpoint.scala
- Test-source: backend/src/test/scala/com/gm2211/turbol/turbulence/CategoriesTest.scala
- Test-source: backend/src/test/scala/com/gm2211/turbol/turbulence/AircraftResponseTest.scala
- Formal: none (a constant factor per class)
- Verify: test categories/class-specific-thresholds:

### Requirement: Wing loading response

Each aircraft classifies turbulence as EDR times a response factor against the medium thresholds:
for types in the wing-loading table, the factor is the type's gust load per unit gust relative to an
A320, so lighter-loaded wings feel the same air more.

Details: Pratt's gust load formula (NACA Report 1206): dn = rho V a Kg U / (2 W/S), Kg = 0.88 mu /
(5.3 + mu), mu = 2 (W/S) / (rho c a g), c = S / b, with a from the DATCOM swept-wing lift-curve
slope at the cruise Mach number, W at 85% of MTOW, evaluated at FL350 (rho 0.38 kg/m3) with the
type's typical cruise TAS. Factors are rounded to 0.01 and clamped to 0.5-2.5. Examples: B744 0.74,
B77W 0.81, A320 and B738 1.00, E190 1.10, CL35 1.69, C172 1.81. The table covers common airliners,
regional aircraft and some business and general aviation types; others fall back to
class-specific-thresholds. The EDR thresholds themselves stay as calibrated
(medium-thresholds-calibrated).

Source: "are we adjusting perceived turbulence for aircraft based on its wingloading?" (Giulio,
turbol project thread, 2026-10-12)

Legacy id: `wing-loading-response`

- Implementation: backend/src/main/scala/com/gm2211/turbol/turbulence/AircraftResponse.scala
- Test-source: backend/src/test/scala/com/gm2211/turbol/turbulence/CategoriesTest.scala
- Test-source: backend/src/test/scala/com/gm2211/turbol/turbulence/AircraftResponseTest.scala
- Formal: none (a physics formula and table lookup, with no state)
- Verify: test categories/wing-loading-response:

### Requirement: Aircraft class from adsb

A live aircraft's weight class comes from its ADS-B wake category and type code: wide-bodies and
category A5 are Heavy, categories A1 and A2 and light types (piston and turboprop singles and twins,
Citations and other small business jets, such as C25A) are Light, everything else is Medium.

Legacy id: `aircraft-class-from-adsb`

- Implementation: backend/src/main/scala/com/gm2211/turbol/turbulence/TurbulenceCategory.scala
- Test-source: backend/src/test/scala/com/gm2211/turbol/turbulence/CategoriesTest.scala
- Formal: none (a pure classification of two strings)
- Verify: test categories/aircraft-class-from-adsb:

### Requirement: Consistent category colours

Each category has one colour, used identically by map tiles, route lines, profiles, legends and the
3D view.

Details: Smooth is green, Light is lime green (#84cc16), Moderate orange, Severe red, Extreme
purple. Light was yellow until Giulio asked for it to be green; lime keeps it distinct from Smooth.

Source: "why is light shown as yellow instead of green"

Legacy id: `consistent-category-colours`

- Implementation: backend/src/main/scala/com/gm2211/turbol/turbulence/TileRenderer.scala
- Implementation: frontend/src/api/turbulence.ts
- Test-source: backend/src/test/scala/com/gm2211/turbol/turbulence/CategoriesTest.scala
- Test-source: frontend/src/components/turbulence/__tests__/categoryColours.spec.ts
- Formal: none (a static colour table)
- Verify: test categories/consistent-category-colours:

### Requirement: Daily pirep calibration samples

PIREP-vs-GTG calibration samples are collected twice a day (00:45 and 12:45 UTC) by a Modal job into
a Modal Volume, so enough accumulate to train a severity model; one command merges them into the
file calibrate.py analyze reads.

Details: data-pipeline/modal_collect.py runs calibrate.py collect against yesterday 00:00 UTC to
now, since NOMADS keeps only about two days. Each run is stored under matches/ and pireps_raw/ in
the turbol-calib volume; the merge entrypoint de-duplicates reports that appear in overlapping runs.

Legacy id: `daily-pirep-calibration-samples`

- Implementation: data-pipeline/modal_collect.py
- Implementation: data-pipeline/calibrate.py
- Test-source: data-pipeline/tests/test_calibration_job.py
- Formal: none (a cron schedule and a de-duplicating file merge run by one job)
- Verify: test test_categories__daily_pirep_calibration_samples__

### Requirement: Pirep severity research model

A research model trained on the stored PIREP-vs-GTG samples is compared with the fixed thresholds as
a predictor of PIREPs, and exported as a lookup table (data-pipeline/models/edr_remap.json) for
previewing redrawn EDR volumes locally. Production classification does not use it and is unchanged.

Details: data-pipeline/modal_train.py (Modal app turbol-severity-train) trains on every stored
sample with time-based evaluation only (latest-part holdout and blocked-by-time CV) and reports
Peirce skill, ROC AUC and severity MAE with bootstrap intervals; data-pipeline/models/REPORT.md
holds the verdict. The table maps raw EDR and altitude to a PIREP-calibrated EDR for a medium
aircraft, so the existing thresholds applied to it give the model's category.

Source: "I'd like to research if the approach is a better piedictor of pireps + I'd like to be able
to redraw the edr volumes (maybe we need another model) and preview those locally" (Giulio,
2026-12-04)

Legacy id: `pirep-severity-research-model`

- Implementation: data-pipeline/severity_model.py
- Implementation: data-pipeline/modal_train.py
- Test-source: data-pipeline/tests/test_severity_model.py
- Test-source: data-pipeline/tests/test_calibration_job.py
- Formal: none (statistical model training and evaluation)
- Verify: test test_categories__pirep_severity_research_model__
