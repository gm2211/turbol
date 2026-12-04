"""
Research: does a model trained on PIREPs predict them better than the fixed
EDR thresholds the app uses today?  Pure numpy / scikit-learn, no Modal, so it
can be unit-tested locally; modal_train.py runs it on the Modal volume.

Input is a merged matches.json document (see modal_collect.merge_matches).
Nothing here touches production classification: the output is a research
report and a lookup table (edr_remap.json) for previewing.

Models compared, per GTG product (nowcast = gtgn, forecast = gtg_f002):

  thresholds_current  fixed thresholds on point EDR x weight factor (the app)
  thresholds_refit    the same score, thresholds refit on the training data
                      (what calibrate.py does)
  volume              monotone gradient boosting on point EDR x weight factor
                      and altitude only: everything that exists at every grid
                      cell, so it can be tabulated as edr_remap.json
  rich                adds 10/20/40 km neighbourhood maxima, weight factor,
                      lat, lon and UTC hour
  *_anchor            volume / rich again, but decided with the cutoffs the
                      remap table implies (expected level 0.5 light, 1.5
                      moderate) instead of cutoffs tuned on training data
"""
import json
from datetime import datetime, timezone

import numpy as np

PRODUCTS = {"nowcast": "gtgn", "forecast": "gtg_f002"}
WEIGHT_FACTOR = {"light": 1.25, "medium": 1.0, "heavy": 0.8, "unknown": 1.0}
CURRENT = (0.12, 0.14, 0.44, 0.79)  # light, moderate, severe, extreme (medium aircraft)

# Expected severity level (0..4) -> EDR-equivalent, so that the existing
# thresholds applied to the remapped EDR reproduce the model's category.
ANCHOR_S = [0.0, 0.5, 1.5, 2.5, 3.5, 4.0]
ANCHOR_EDR = [0.0, 0.12, 0.14, 0.44, 0.79, 1.0]

EDR_STEP = 0.005
N_EDR = 255  # 0 .. 1.27
ALTITUDES_FT = list(range(2000, 46001, 2000))
BLEND_START, BLEND_END = 0.30, 0.45  # raw EDR: model fully trusted below, identity above
SMOOTH_WINDOW = 7  # table cells (0.035 EDR) of moving average on the expected level

# Same boundaries as calibrate.py: LGT-MOD (1.5) counts as light-or-worse and
# is left out of the moderate fit; SMTH-LGT (0.5) is left out of the light fit.
BOUNDS = {
    "light": (lambda y: y == 0, lambda y: y >= 1),
    "moderate": (lambda y: y <= 1, lambda y: y >= 2),
}
GRID = np.round(np.arange(0.05, 0.60, 0.005), 3)
METRICS = ["pss_light", "pss_moderate", "auc_light", "auc_moderate", "mae"]
GAP_S = 3600  # purge this much around a test block so neighbouring reports don't leak


# ------------------------------------------------------------------ data --

def build_arrays(obs, product):
    """Arrays for the observations that have a point EDR for `product`."""
    key = PRODUCTS[product]

    def g(o, r):
        v = (o.get(key) or {}).get(r)
        return np.nan if v is None else float(v)

    rows = [o for o in obs if np.isfinite(g(o, "0"))]
    rows.sort(key=lambda o: o["t"])
    a = {
        "t": np.array([o["t"] for o in rows], float),
        "y": np.array([o["level"] for o in rows], float),
        "wf": np.array([WEIGHT_FACTOR.get(o.get("weight"), 1.0) for o in rows]),
        "alt": np.clip([(o["lo_ft"] + o["hi_ft"]) / 2 for o in rows], 2000, 46000).astype(float),
        "lat": np.array([o["lat"] for o in rows], float),
        "lon": np.array([o["lon"] for o in rows], float),
        "hour": np.array([datetime.fromtimestamp(o["t"], timezone.utc).hour for o in rows], float),
    }
    for r in ("0", "10", "20", "40"):
        a[f"e{r}"] = np.array([g(o, r) for o in rows], float)
    for r in ("10", "20", "40"):  # a missing neighbourhood max is at least the point value
        a[f"e{r}"] = np.where(np.isfinite(a[f"e{r}"]), a[f"e{r}"], a["e0"])
    return a


def take(a, idx):
    return {k: v[idx] for k, v in a.items()}


def volume_features(a):
    return np.column_stack([a["e0"] * a["wf"], a["alt"]])


def rich_features(a):
    wf = a["wf"]
    return np.column_stack([a["e0"] * wf, a["e10"] * wf, a["e20"] * wf, a["e40"] * wf,
                            a["alt"], wf, a["lat"], a["lon"], a["hour"]])


MODELS = {
    "volume": (volume_features, [1, 0]),
    "rich": (rich_features, [1, 1, 1, 1, 0, 0, 0, 0, 0]),
}


def make_regressor(mono):
    from sklearn.ensemble import HistGradientBoostingRegressor
    return HistGradientBoostingRegressor(
        max_depth=3, learning_rate=0.05, max_iter=200, min_samples_leaf=30,
        l2_regularization=1.0, monotonic_cst=mono, random_state=0)


# --------------------------------------------------------------- metrics --

def blocked_folds(t, k, gap=GAP_S):
    """Contiguous time blocks of (nearly) equal count. Yields (train, test)
    index arrays; training reports within `gap` seconds of the test block
    are dropped."""
    order = np.argsort(t)
    for block in np.array_split(order, k):
        lo, hi = t[block].min(), t[block].max()
        train = np.where((t < lo - gap) | (t > hi + gap))[0]
        yield train, np.sort(block)


def cat_level(score, light, moderate):
    return (np.where(score >= light, 1, 0) + (score >= moderate)
            + (score >= CURRENT[2]) + (score >= CURRENT[3])).astype(float)


def pss(score_dec, neg, pos):
    if neg.sum() == 0 or pos.sum() == 0:
        return np.nan
    return float(score_dec[pos].mean() - score_dec[neg].mean())


def best_cut(score, y, bound, cands):
    neg, pos = BOUNDS[bound][0](y), BOUNDS[bound][1](y)
    if neg.sum() < 5 or pos.sum() < 5:
        return float(np.median(cands))
    s = [pss(score >= c, neg, pos) for c in cands]
    return float(cands[int(np.nanargmax(s))])


def quantile_cands(score):
    return np.unique(np.quantile(score, np.linspace(0.02, 0.98, 97)))


def entry(score, light, moderate, pred):
    return {"score": np.asarray(score, float),
            "dec": {"light": np.asarray(light), "moderate": np.asarray(moderate)},
            "pred": np.asarray(pred, float)}


def oof_cuts(feat_fn, mono, tr, k=4):
    """Cutoffs on the expected level, tuned on out-of-fold predictions of the
    training set (blocked by time), so a flexible model isn't tuned in-sample."""
    X = feat_fn(tr)
    oof = np.full(len(tr["y"]), np.nan)
    for a, b in blocked_folds(tr["t"], k):
        oof[b] = np.clip(make_regressor(mono).fit(X[a], tr["y"][a]).predict(X[b]), 0, 4)
    ok = np.isfinite(oof)
    cands = quantile_cands(oof[ok])
    return {b: best_cut(oof[ok], tr["y"][ok], b, cands) for b in BOUNDS}


def fit_entries(tr, te):
    """Fit every model on `tr`, return their score / decisions on `te`."""
    out = {}
    sc = te["e0"] * te["wf"]
    out["thresholds_current"] = entry(sc, sc >= CURRENT[0], sc >= CURRENT[1],
                                      cat_level(sc, CURRENT[0], CURRENT[1]))
    ctr = tr["e0"] * tr["wf"]
    cut = {b: best_cut(ctr, tr["y"], b, GRID) for b in BOUNDS}
    if cut["moderate"] < cut["light"]:
        cut["moderate"] = cut["light"]
    out["thresholds_refit"] = entry(sc, sc >= cut["light"], sc >= cut["moderate"],
                                    cat_level(sc, cut["light"], cut["moderate"]))
    out["_cuts_refit"] = cut
    for name, (feat_fn, mono) in MODELS.items():
        cuts = oof_cuts(feat_fn, mono, tr)
        s = np.clip(make_regressor(mono).fit(feat_fn(tr), tr["y"]).predict(feat_fn(te)), 0, 4)
        out[name] = entry(s, s >= cuts["light"], s >= cuts["moderate"], s)
        out[f"{name}_anchor"] = entry(s, s >= 0.5, s >= 1.5, s)
        out[f"_cuts_{name}"] = cuts
    return out


def concat_entries(parts):
    keys = [k for k in parts[0] if not k.startswith("_")]
    return {k: {"score": np.concatenate([p[k]["score"] for p in parts]),
                "dec": {b: np.concatenate([p[k]["dec"][b] for p in parts]) for b in BOUNDS},
                "pred": np.concatenate([p[k]["pred"] for p in parts])} for k in keys}


def auc(score, neg, pos):
    from sklearn.metrics import roc_auc_score
    m = neg | pos
    if neg.sum() == 0 or pos.sum() == 0:
        return np.nan
    return float(roc_auc_score(pos[m], score[m]))


def metrics(y, e, idx):
    y, sc, pr = y[idx], e["score"][idx], e["pred"][idx]
    out = {}
    for b, (fneg, fpos) in BOUNDS.items():
        neg, pos = fneg(y), fpos(y)
        out[f"pss_{b}"] = pss(e["dec"][b][idx], neg, pos)
        out[f"auc_{b}"] = auc(sc, neg, pos)
    out["mae"] = float(np.abs(pr - y).mean())
    return out


def evaluate(y, t, entries, n_boot, seed=0, baseline="thresholds_current"):
    """Point estimates, block-bootstrap 90% intervals (resampling whole UTC
    hours, because neighbouring reports are correlated) and paired-difference
    intervals against `baseline` from the same resamples."""
    rng = np.random.default_rng(seed)
    hours = (t // 3600).astype(int)
    blocks = [np.where(hours == h)[0] for h in np.unique(hours)]
    allidx = np.arange(len(y))
    point = {m: metrics(y, e, allidx) for m, e in entries.items()}
    boots = {m: {k: [] for k in METRICS} for m in entries}
    for _ in range(n_boot):
        idx = np.concatenate([blocks[i] for i in rng.integers(0, len(blocks), len(blocks))])
        for m, e in entries.items():
            r = metrics(y, e, idx)
            for k in METRICS:
                boots[m][k].append(r[k])

    def ci(v):
        v = np.array(v, float)
        v = v[np.isfinite(v)]
        return [float(np.percentile(v, 5)), float(np.percentile(v, 95))] if len(v) else [None, None]

    res = {}
    for m in entries:
        res[m] = {}
        for k in METRICS:
            d = np.array(boots[m][k]) - np.array(boots[baseline][k])
            lo, hi = ci(d)
            res[m][k] = {"est": point[m][k], "ci90": ci(boots[m][k]),
                         "diff_vs_current": {"est": point[m][k] - point[baseline][k], "ci90": [lo, hi],
                                             "excludes_zero": bool(lo is not None and (lo > 0 or hi < 0))}}
    return res


def counts(y):
    return {"n": int(len(y)), "neg": int((y == 0).sum()), "light_or_worse": int((y >= 1).sum()),
            "moderate_or_worse": int((y >= 2).sum()), "severe_or_worse": int((y >= 3).sum())}


# --------------------------------------------------------- research runs --

def holdout_run(a, test_frac=0.28, n_boot=1000):
    t = a["t"]
    split = np.quantile(t, 1 - test_frac)
    te = np.where(t >= split)[0]
    tr = np.where(t < split - GAP_S)[0]
    ents = fit_entries(take(a, tr), take(a, te))
    cuts = {k[6:]: v for k, v in ents.items() if k.startswith("_cuts_")}
    ents = {k: v for k, v in ents.items() if not k.startswith("_")}
    return {"split_utc": datetime.fromtimestamp(split, timezone.utc).isoformat(),
            "train": counts(a["y"][tr]), "test": counts(a["y"][te]), "cuts": cuts,
            "models": evaluate(a["y"][te], t[te], ents, n_boot)}


def cv_run(a, k=5, n_boot=1000):
    parts, ys, ts = [], [], []
    for tr, te in blocked_folds(a["t"], k):
        parts.append(fit_entries(take(a, tr), take(a, te)))
        ys.append(a["y"][te])
        ts.append(a["t"][te])
    y, t = np.concatenate(ys), np.concatenate(ts)
    return {"folds": k, "test": counts(y),
            "models": evaluate(y, t, concat_entries(parts), n_boot)}


# --------------------------------------------------------- remap tables --

def remap_table(model, anchor_s=None, anchor_edr=None):
    """rows = altitudes_ft, columns = raw EDR i * 0.005: PIREP-calibrated EDR
    for a medium aircraft. Monotone in EDR by construction (and re-enforced),
    within [0, 1.27], identity above BLEND_END."""
    anchor_s = anchor_s or ANCHOR_S
    anchor_edr = anchor_edr or ANCHOR_EDR
    edr = np.arange(N_EDR) * EDR_STEP
    blend = np.clip((edr - BLEND_START) / (BLEND_END - BLEND_START), 0, 1)
    rows = []
    for alt in ALTITUDES_FT:
        X = np.column_stack([edr, np.full(N_EDR, float(alt))])
        s = np.clip(model.predict(X), 0, 4)
        pad = SMOOTH_WINDOW // 2
        s = np.convolve(np.pad(s, pad, mode="edge"), np.ones(SMOOTH_WINDOW) / SMOOTH_WINDOW, "valid")
        v = np.minimum(np.interp(s, anchor_s, anchor_edr), BLEND_END)  # never above the identity it blends into
        v = (1 - blend) * v + blend * edr
        v = np.clip(np.maximum.accumulate(v), 0, 1.27)
        rows.append([round(float(x), 4) for x in v])
    return rows


def tuned_anchors(cuts):
    """Anchors with the training-tuned cutoffs in place of 0.5 / 1.5."""
    c_l = min(max(cuts["light"], 0.05), 2.0)
    c_m = max(cuts["moderate"], c_l + 0.05)
    c_m = min(c_m, 2.4)
    return [0.0, c_l, c_m, 2.5, 3.5, 4.0], ANCHOR_EDR


def table_doc(name, tables, trained_at):
    return {"version": 1, "name": name, "trained_at": trained_at, "edr_step": EDR_STEP,
            "altitudes_ft": ALTITUDES_FT, "tables": tables}


def lift_summary(tables, raw=(0.02, 0.05, 0.08), alts=(10000, 22000, 34000, 42000)):
    out = {}
    for p, rows in tables.items():
        out[p] = {f"{alt}ft": {f"raw_{r}": rows[ALTITUDES_FT.index(alt)][int(round(r / EDR_STEP))]
                               for r in raw} for alt in alts}
    return out


# ------------------------------------------------------------------ plots --

def plot_remap(tables):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    edr = np.arange(N_EDR) * EDR_STEP
    fig, axes = plt.subplots(1, 2, figsize=(12, 5))
    for ax, (p, rows) in zip(axes, tables.items()):
        for alt, c in ((10000, "#4c78a8"), (22000, "#59a14f"), (34000, "#e15759"), (42000, "#b07aa1")):
            ax.plot(edr, rows[ALTITUDES_FT.index(alt)], color=c, label=f"{alt:,} ft")
        ax.plot(edr, edr, "k:", label="identity")
        for thr, name in ((0.12, "Light"), (0.14, "Moderate")):
            ax.axhline(thr, color="#999", lw=0.8)
        ax.set_xlim(0, 0.6)
        ax.set_ylim(0, 0.6)
        ax.set_xlabel("raw EDR (medium aircraft)")
        ax.set_ylabel("PIREP-calibrated EDR")
        ax.set_title(f"{p}: volume-model remap")
        ax.grid(alpha=0.3)
        ax.legend(fontsize=8)
    fig.suptitle("Remap table; horizontal lines = Light 0.12 / Moderate 0.14 thresholds")
    fig.tight_layout()
    return fig


def plot_skill(results):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    names = ["thresholds_current", "thresholds_refit", "volume", "rich", "volume_anchor", "rich_anchor"]
    fig, axes = plt.subplots(2, 5, figsize=(20, 7), sharey=True)
    for r, p in enumerate(PRODUCTS):
        for c, m in enumerate(METRICS):
            ax = axes[r, c]
            for j, (kind, color, off) in enumerate((("holdout", "#e15759", -0.15), ("cv", "#4c78a8", 0.15))):
                mod = results[p][kind]["models"]
                y = np.arange(len(names)) + off
                est = np.array([mod[n][m]["est"] for n in names], float)
                lo = np.array([mod[n][m]["ci90"][0] for n in names], float)
                hi = np.array([mod[n][m]["ci90"][1] for n in names], float)
                ax.errorbar(est, y, xerr=[est - lo, hi - est], fmt="o", color=color, ms=4,
                            label={"holdout": "time holdout", "cv": "blocked CV"}[kind])
            ax.set_yticks(range(len(names)), names if c == 0 else [])
            ax.invert_yaxis()
            ax.set_title(f"{p}: {m}")
            ax.grid(alpha=0.3)
            if r == 0 and c == 0:
                ax.legend(fontsize=8)
    fig.tight_layout()
    return fig


# ------------------------------------------------------------- reporting --

def fmt(x):
    return f"{x['est']:.3f} [{x['ci90'][0]:.3f}, {x['ci90'][1]:.3f}]"


def results_markdown(results):
    lines = []
    for kind, title in (("holdout", "Time holdout (latest ~28%)"), ("cv", "Blocked-by-time CV, 5 folds (pooled)")):
        for p in PRODUCTS:
            r = results[p][kind]
            lines += ["", f"### {title}: {p}", "",
                      f"test n={r['test']['n']} (light+ {r['test']['light_or_worse']}, "
                      f"moderate+ {r['test']['moderate_or_worse']}, severe+ {r['test']['severe_or_worse']})", "",
                      "| model | PSS light | PSS moderate | AUC light | AUC moderate | MAE (levels) | PSS mod. diff vs current | AUC mod. diff vs current |",
                      "|---|---|---|---|---|---|---|---|"]
            for name, m in r["models"].items():
                d_p, d_a = m["pss_moderate"]["diff_vs_current"], m["auc_moderate"]["diff_vs_current"]
                diffs = ("-", "-") if name == "thresholds_current" else tuple(
                    f"{d['est']:+.3f} [{d['ci90'][0]:+.3f}, {d['ci90'][1]:+.3f}]{' *' if d['excludes_zero'] else ''}"
                    for d in (d_p, d_a))
                lines.append(f"| {name} | {fmt(m['pss_light'])} | {fmt(m['pss_moderate'])} | "
                             f"{fmt(m['auc_light'])} | {fmt(m['auc_moderate'])} | {fmt(m['mae'])} | "
                             f"{diffs[0]} | {diffs[1]} |")
    lines += ["", "`*` = the paired-difference 90% interval excludes zero."]
    return "\n".join(lines)


def run(doc, n_boot=1000, now=None):
    """The whole study on a merged matches document. Returns
    (results dict, {output name: bytes})."""
    import io
    now = now or datetime.now(timezone.utc)
    obs = doc["obs"]
    results = {"window": [doc["start"], doc["end"]], "n_obs": len(obs),
               "n_by_intensity": {k: sum(o["intensity"] == k for o in obs)
                                  for k in sorted({o["intensity"] for o in obs})},
               "edr_quantiles_at_reports": {}}
    tables, tuned_tables, models = {}, {}, {}
    for p in PRODUCTS:
        a = build_arrays(obs, p)
        e = a["e0"]
        results["edr_quantiles_at_reports"][p] = {str(q): round(float(np.quantile(e, q)), 4)
                                                  for q in (0.5, 0.9, 0.99, 1.0)}
        results[p] = {"n_with_product": int(len(e)), "holdout": holdout_run(a, n_boot=n_boot),
                      "cv": cv_run(a, n_boot=n_boot)}
        feat_fn, mono = MODELS["volume"]
        final = make_regressor(mono).fit(feat_fn(a), a["y"])
        tables[p] = remap_table(final)
        cuts = oof_cuts(feat_fn, mono, a)
        results[p]["volume_cutoffs_all_data"] = cuts
        tuned_tables[p] = remap_table(final, *tuned_anchors(cuts))
    results["lift"] = lift_summary(tables)
    results["lift_tuned"] = lift_summary(tuned_tables)
    results["stamp"] = now.strftime("%Y%m%dT%H%M")
    iso = now.replace(microsecond=0).isoformat().replace("+00:00", "Z")
    out = {
        "models/edr_remap.json": json.dumps(table_doc("pirep-severity-v1", tables, iso)).encode(),
        "models/edr_remap_tuned.json": json.dumps(table_doc("pirep-severity-v1-tuned", tuned_tables, iso)).encode(),
        "models/report.json": json.dumps(results, indent=1).encode(),
        "models/results_table.md": results_markdown(results).encode(),
    }
    for name, fig in (("out/severity_remap_curves.png", plot_remap(tables)),
                      ("out/severity_skill.png", plot_skill(results))):
        buf = io.BytesIO()
        fig.savefig(buf, format="png", dpi=110)
        out[name] = buf.getvalue()
    return results, out
