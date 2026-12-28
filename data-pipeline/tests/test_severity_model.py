"""Offline tests for severity_model (synthetic reports, no Modal, no network)."""
import numpy as np
import pytest

import severity_model as sm


def synth(n=900, seed=0):
    """Reports whose severity rises with EDR, spread over 40 hours."""
    rng = np.random.default_rng(seed)
    obs = []
    for i in range(n):
        e = float(rng.gamma(2.0, 0.05))
        lvl = float(np.clip(np.round((e + rng.normal(0, 0.06)) / 0.08 * 2) / 2, 0, 3))
        f = lambda m: round(e * m + abs(rng.normal(0, 0.01)), 4)  # noqa: E731
        obs.append({
            "t": 1_800_000_000 + int(i / n * 40 * 3600), "lat": 35.0 + rng.normal(), "lon": -95.0 + rng.normal(),
            "lo_ft": 30000, "hi_ft": 34000, "intensity": "X", "level": lvl,
            "weight": ["light", "medium", "heavy", "unknown"][i % 4],
            "gtgn": {"0": round(e, 4), "10": f(1.1), "20": f(1.2), "40": f(1.3)},
            "gtg_f002": {"0": round(e * 0.9, 4), "10": f(1.0), "20": None, "40": f(1.2)},
        })
    obs[5]["gtgn"] = None  # missing product values must be tolerated
    return {"start": "2026-12-03T00:00:00+00:00", "end": "2026-12-04T16:00:00+00:00", "obs": obs}


@pytest.fixture(scope="module")
def study():
    return sm.run(synth(), n_boot=20)


def test_categories__pirep_severity_research_model__arrays_skip_missing_and_sorted():
    a = sm.build_arrays(synth()["obs"], "nowcast")
    assert len(a["t"]) == 899
    assert np.all(np.diff(a["t"]) >= 0)


def test_categories__pirep_severity_research_model__blocked_folds_never_leak_neighbours():
    t = np.sort(np.random.default_rng(1).integers(0, 10 * 3600, 400)).astype(float)
    for tr, te in sm.blocked_folds(t, 5):
        assert not (set(tr) & set(te))
        assert np.all((t[tr] < t[te].min() - sm.GAP_S) | (t[tr] > t[te].max() + sm.GAP_S))


def test_categories__pirep_severity_research_model__holdout_is_time_ordered():
    a = sm.build_arrays(synth()["obs"], "nowcast")
    r = sm.holdout_run(a, n_boot=5)
    assert r["train"]["n"] + r["test"]["n"] <= len(a["t"])
    assert 0.2 < r["test"]["n"] / len(a["t"]) < 0.35


def test_categories__pirep_severity_research_model__tables_contract(study):
    _, out = study
    import json
    doc = json.loads(out["models/edr_remap.json"])
    assert doc["version"] == 1 and doc["name"] == "pirep-severity-v1" and doc["edr_step"] == 0.005
    alts = doc["altitudes_ft"]
    assert alts == sorted(alts) and alts[0] == 2000
    for p in ("nowcast", "forecast"):
        rows = doc["tables"][p]
        assert len(rows) == len(alts)
        for row in rows:
            assert len(row) == 255
            assert all(0 <= v <= 1.27 for v in row)
            assert all(b >= a for a, b in zip(row, row[1:]))
            assert row[-1] == pytest.approx(1.27, abs=1e-3)  # identity far above the data


def test_categories__pirep_severity_research_model__identity_above_blend_end(study):
    _, out = study
    import json
    row = json.loads(out["models/edr_remap.json"])["tables"]["nowcast"][8]
    i = int(round(sm.BLEND_END / sm.EDR_STEP))
    for k in range(i, 255):
        assert row[k] == pytest.approx(k * sm.EDR_STEP, abs=1e-3)


def test_categories__pirep_severity_research_model__remap_reproduces_anchor_categories():
    """Expected level 2 must land between the Moderate and Severe thresholds."""
    v = np.interp([0.0, 0.4, 1.0, 2.0, 3.0, 4.0], sm.ANCHOR_S, sm.ANCHOR_EDR)
    assert v[1] < 0.12 <= 0.12 <= np.interp(0.5, sm.ANCHOR_S, sm.ANCHOR_EDR)
    assert 0.14 <= v[3] < 0.44


def test_categories__pirep_severity_research_model__results_have_intervals(study):
    res, out = study
    m = res["nowcast"]["holdout"]["models"]
    assert {"thresholds_current", "thresholds_refit", "volume", "rich"} <= set(m)
    lo, hi = m["volume"]["pss_moderate"]["ci90"]
    assert lo <= m["volume"]["pss_moderate"]["est"] <= hi or np.isnan(lo)
    assert "out/severity_skill.png" in out and out["out/severity_skill.png"][:4] == b"\x89PNG"
    assert m["volume"]["auc_moderate"]["est"] > 0.7  # synthetic signal is strong
