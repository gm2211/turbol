"""Offline tests for the daily PIREP collector and the training job: the real modal_collect, modal_train and
calibrate code, with a stand-in for the Modal SDK (not installed for tests) and no network."""
import importlib
import json
import sys
import types
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest


class FakeApp:
    def __init__(self, name):
        self.name = name
        self.functions = {}

    def function(self, **options):
        def register(f):
            self.functions[f.__name__] = options
            return f

        return register

    def local_entrypoint(self):
        return lambda f: f


class FakeVolume:
    """A Modal Volume held in a local directory."""

    def __init__(self, root):
        self.root = root
        self.commits = 0

    def commit(self):
        self.commits += 1

    def reload(self):
        pass

    def listdir(self, path):
        return [types.SimpleNamespace(path=f"{path}/{p.name}") for p in (self.root / path).iterdir()]

    def read_file(self, path):
        yield (self.root / path).read_bytes()


@pytest.fixture
def modal_job(monkeypatch, tmp_path):
    """Import a Modal module against the stand-in SDK, with its /vol mapped to a temporary directory."""
    volume = FakeVolume(tmp_path / "vol")
    named = []

    def from_name(name, **_):
        named.append(name)
        return volume

    image = types.SimpleNamespace()
    for step in ("apt_install", "uv_pip_install", "add_local_python_source"):
        setattr(image, step, lambda *a, **k: image)
    fake = types.SimpleNamespace(
        App=FakeApp,
        Volume=types.SimpleNamespace(from_name=from_name),
        Image=types.SimpleNamespace(debian_slim=lambda **k: image),
        Cron=lambda expression: ("cron", expression),
    )
    monkeypatch.setitem(sys.modules, "modal", fake)

    def load(name):
        monkeypatch.delitem(sys.modules, name, raising=False)
        module = importlib.import_module(name)
        monkeypatch.setattr(
            module, "Path", lambda p: volume.root if str(p) == "/vol" else Path(str(p).replace("/vol", str(volume.root), 1))
        )
        return module

    return types.SimpleNamespace(load=load, volume=volume, named=named)


def report(t, raw, value=None):
    return {"t": t, "lat": 40.0, "lon": -90.0, "lo_ft": 30000, "hi_ft": 34000, "intensity": "LGT", "level": 1,
            "weight": "medium", "raw": raw, "gtgn": None if value is None else {"0": value}, "gtg_f002": None}


def test_categories__daily_pirep_calibration_samples__collected_at_0045_and_1245_utc(modal_job):
    collector = modal_job.load("modal_collect")
    options = collector.app.functions["collect_job"]
    assert options["schedule"] == ("cron", "45 0,12 * * *")
    assert options["volumes"] == {"/vol": modal_job.volume}
    assert modal_job.named == ["turbol-calib"]


def test_categories__daily_pirep_calibration_samples__each_run_is_stored_from_yesterday_to_now(modal_job, monkeypatch):
    collector = modal_job.load("modal_collect")
    import calibrate

    asked = []
    monkeypatch.setattr(calibrate, "fetch_pireps", lambda start, end: asked.append((start, end)) or [])
    monkeypatch.setattr(calibrate.gc, "grid_projector", lambda: None)
    before = datetime.now(timezone.utc)
    assert collector.collect_job() == 0

    [(start, end)] = asked
    assert start == (before - timedelta(days=1)).replace(hour=0, minute=0, second=0, microsecond=0)
    assert before - timedelta(minutes=31) < end <= datetime.now(timezone.utc)
    stored = sorted(p.relative_to(modal_job.volume.root).as_posix() for p in modal_job.volume.root.rglob("*.json"))
    stamp = end.strftime("%Y%m%dT%H%M")
    assert stored == [f"matches/{stamp}.json", f"pireps_raw/{stamp}.json"]
    assert modal_job.volume.commits == 1


def test_categories__daily_pirep_calibration_samples__one_command_merges_runs_without_duplicates(
    modal_job, tmp_path
):
    collector = modal_job.load("modal_collect")
    matches = modal_job.volume.root / "matches"
    matches.mkdir(parents=True)
    meta = {"lead_h": 2, "radii_km": [0]}
    (matches / "a.json").write_text(json.dumps(
        {**meta, "start": "2026-12-01T00:00:00+00:00", "end": "2026-12-01T12:00:00+00:00",
         "obs": [report(2, "UA /OV B"), report(1, "UA /OV A")]}))
    (matches / "b.json").write_text(json.dumps(
        {**meta, "start": "2026-12-01T06:00:00+00:00", "end": "2026-12-02T00:00:00+00:00",
         "obs": [report(2, "UA /OV B", 0.2), report(3, "UA /OV C")]}))
    out = tmp_path / "merged.json"
    collector.merge(str(out))

    merged = json.loads(out.read_text())
    assert [o["raw"] for o in merged["obs"]] == ["UA /OV A", "UA /OV B", "UA /OV C"]
    assert merged["obs"][1]["gtgn"] == {"0": 0.2}  # the copy with more samples
    assert (merged["start"], merged["end"]) == ("2026-12-01T00:00:00+00:00", "2026-12-02T00:00:00+00:00")


def test_categories__pirep_severity_research_model__training_job_uses_every_stored_sample(modal_job, monkeypatch):
    trainer = modal_job.load("modal_train")
    import severity_model

    matches = modal_job.volume.root / "matches"
    matches.mkdir(parents=True)
    for name, t in (("a", 1), ("b", 2)):
        (matches / f"{name}.json").write_text(json.dumps(
            {"lead_h": 2, "radii_km": [0], "start": name, "end": name, "obs": [report(t, name)]}))
    trained_on = []

    def run(doc, n_boot):
        trained_on.append([o["raw"] for o in doc["obs"]])
        return {"stamp": "s1"}, {"models/edr_remap.json": b"{}"}

    monkeypatch.setattr(severity_model, "run", run)
    assert trainer.app.name == "turbol-severity-train"
    assert trainer.train_job(n_boot=1) == ("s1", {"models/edr_remap.json": b"{}"})
    assert trained_on == [["a", "b"]]
    assert (modal_job.volume.root / "models" / "s1" / "edr_remap.json").read_bytes() == b"{}"
