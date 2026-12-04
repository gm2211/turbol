"""
Collect PIREP-vs-GTG calibration samples daily on Modal.

NOMADS only keeps about two days of GTG data, so one local
`calibrate.py collect` yields little. This app runs collect() twice a day in
Modal and stores each run's matches.json in a Modal Volume, so samples pile
up over weeks.

  modal deploy modal_collect.py              start the schedule (00:45 and 12:45 UTC)
  modal run modal_collect.py::collect_job    run one collection now
  modal run modal_collect.py::merge          merge all stored runs into
                                             data/calib/matches.json

Then `uv run calibrate.py analyze` works on the merged file.
"""
import json
import shutil
import tempfile
from collections import Counter
from datetime import datetime
from pathlib import Path

import modal

app = modal.App("turbol-pirep-collector")
volume = modal.Volume.from_name("turbol-calib", create_if_missing=True)

image = (
    modal.Image.debian_slim(python_version="3.12")
    .apt_install("curl")  # fetch_gtg.curl shells out to the curl binary
    .uv_pip_install("numpy", "pyproj", "eccodes", "eccodeslib")
    .add_local_python_source("calibrate", "gtgn_common", "fetch_gtg")
)


@app.function(
    image=image,
    volumes={"/vol": volume},
    schedule=modal.Cron("45 0,12 * * *"),
    timeout=3600,
    cpu=2,
    memory=4096,
)
def collect_job():
    import calibrate

    with tempfile.TemporaryDirectory() as scratch:
        scratch = Path(scratch)
        calibrate.collect(calib_dir=scratch)
        matches = json.loads((scratch / "matches.json").read_text())
        stamp = datetime.fromisoformat(matches["end"]).strftime("%Y%m%dT%H%M")
        for sub, name in (("matches", "matches.json"), ("pireps_raw", "pireps_raw.json")):
            dest = Path("/vol") / sub / f"{stamp}.json"
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(scratch / name, dest)
    volume.commit()
    n = len(matches["obs"])
    print(f"Stored {n} observations as {stamp}")
    return n


def obs_key(o):
    """A report is identified by when and where it was made and what it said."""
    return (o["t"], o["lat"], o["lon"], o["lo_ft"], o["hi_ft"], o["raw"])


def n_samples(o):
    """How many product samples the observation has a value for."""
    return sum(
        v is not None
        for product in ("gtgn", "gtg_f002")
        for v in (o.get(product) or {}).values()
    )


def merge_matches(docs):
    """Merge matches.json documents from overlapping runs into one.

    Observations are de-duplicated; start is the earliest and end the
    latest. Of two copies of the same report, the one with more product
    samples wins.
    """
    best = {}
    for doc in docs:
        for o in doc["obs"]:
            k = obs_key(o)
            if k not in best or n_samples(o) > n_samples(best[k]):
                best[k] = o
    return {
        "start": min(d["start"] for d in docs),
        "end": max(d["end"] for d in docs),
        "lead_h": docs[0]["lead_h"],
        "radii_km": docs[0]["radii_km"],
        "obs": sorted(best.values(), key=lambda o: o["t"]),
    }


@app.local_entrypoint()
def merge(out: str = ""):
    # Runs on the local machine, which may not have eccodes: don't import calibrate here.
    vol = modal.Volume.from_name("turbol-calib")
    paths = sorted(e.path for e in vol.listdir("matches"))
    docs = [json.loads(b"".join(vol.read_file(p))) for p in paths]
    if not docs:
        raise SystemExit("No files under matches/ in volume turbol-calib")
    merged = merge_matches(docs)
    dest = Path(out) if out else Path(__file__).parent / "data" / "calib" / "matches.json"
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_text(json.dumps(merged, indent=1))
    levels = Counter(o["intensity"] for o in merged["obs"])
    print(f"{len(paths)} files, {sum(len(d['obs']) for d in docs)} observations, "
          f"{len(merged['obs'])} unique")
    print("per intensity:", ", ".join(f"{k}={v}" for k, v in sorted(levels.items())))
    print(f"Saved {dest}")
