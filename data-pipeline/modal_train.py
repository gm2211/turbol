"""
Train and evaluate the PIREP severity model on Modal (research only; nothing
here changes how the app classifies turbulence).

Reads every matches/*.json from the turbol-calib volume (written by
modal_collect.py), merges overlapping runs, runs severity_model.run, stores
the outputs under models/<stamp>/ in the same volume and downloads them:

  modal run modal_train.py

  -> models/edr_remap.json, edr_remap_tuned.json, report.json, results_table.md
  -> out/severity_remap_curves.png, out/severity_skill.png

Only reads matches/ and writes models/<stamp>/ in the volume. Does not touch
the turbol-pirep-collector app.
"""
import json
from pathlib import Path

import modal

app = modal.App("turbol-severity-train")
volume = modal.Volume.from_name("turbol-calib", create_if_missing=True)

image = (
    modal.Image.debian_slim(python_version="3.12")
    .uv_pip_install("numpy", "scikit-learn", "matplotlib", "modal")
    .add_local_python_source("severity_model", "modal_collect")
)


@app.function(image=image, volumes={"/vol": volume}, timeout=1800, cpu=4, memory=4096)
def train_job(n_boot: int = 1000):
    import severity_model
    from modal_collect import merge_matches

    volume.reload()
    paths = sorted(Path("/vol/matches").glob("*.json"))
    docs = [json.loads(p.read_text()) for p in paths]
    if not docs:
        raise RuntimeError("no files under matches/ in volume turbol-calib")
    merged = merge_matches(docs)
    print(f"{len(paths)} files, {sum(len(d['obs']) for d in docs)} observations, "
          f"{len(merged['obs'])} unique, {merged['start']} -> {merged['end']}")
    results, outputs = severity_model.run(merged, n_boot=n_boot)
    stamp = results["stamp"]
    for name, data in outputs.items():
        dest = Path("/vol/models") / stamp / Path(name).name
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(data)
    volume.commit()
    print(f"Stored outputs under models/{stamp}/")
    return stamp, outputs


@app.local_entrypoint()
def main(n_boot: int = 1000):
    here = Path(__file__).parent
    stamp, outputs = train_job.remote(n_boot)
    for name, data in outputs.items():
        dest = here / name
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(data)
        print(f"Saved {dest}")
    print(f"Volume copy: turbol-calib/models/{stamp}/")
