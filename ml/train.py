#!/usr/bin/env python3
"""Train ATLAS's own prediction model from the bot's dataset.

The cloud engine records every liquid token every 5 minutes with the facts it
saw (features) and labels it an hour later: y = 1 when the price rose 20%
before it fell 15%. This script downloads that dataset, trains a LightGBM
gradient-boosted tree model, tests it on the most recent data it never saw,
and writes a plain JSON model that the engine evaluates without libraries
(frontend/lib/local/model.js). With --upload it installs the model on the
owner's deployment (needs ATLAS_ADMIN_PASSWORD in the environment).

The model is paper-only research: it only scores tokens. The engine never
lets it bypass the fixed safety and risk rules.

    pip install -r ml/requirements.txt
    python ml/train.py                       # download, train, write ml/out/model.json
    ATLAS_ADMIN_PASSWORD=... python ml/train.py --upload
"""

from __future__ import annotations

import argparse
import http.cookiejar
import json
import math
import os
import sys
import time
import urllib.request
from pathlib import Path

import lightgbm as lgb
import numpy as np
import pandas as pd
from sklearn.metrics import roc_auc_score

DEFAULT_URL = "https://atlas-meme-ai.kubiqq.workers.dev"
HORIZON_MS = 60 * 60_000
WIN_UP, LOSS_DOWN, COSTS = 0.20, 0.15, 0.03  # label thresholds and round-trip fees + slippage
BREAK_EVEN = (LOSS_DOWN + COSTS) / (WIN_UP + LOSS_DOWN)  # win rate where a trade pays for itself


# --------------------------------------------------------------------- data


def fetch(url: str, opener=None, data: bytes | None = None, headers: dict | None = None, method: str | None = None) -> bytes:
    request = urllib.request.Request(url, data=data, headers={"user-agent": "atlas-train", **(headers or {})}, method=method)
    with (opener or urllib.request.build_opener()).open(request, timeout=60) as response:
        return response.read()


def download(base: str, cache: Path) -> tuple[list[str], list[dict]]:
    """Downloads every finished chunk; chunks already in `cache` are reused (except the newest)."""
    index = json.loads(fetch(f"{base}/api/v1/ml/dataset"))
    cache.mkdir(parents=True, exist_ok=True)
    rows: list[dict] = []
    chunks = index["chunks"]
    for i, chunk in enumerate(chunks):
        path = cache / (chunk["key"].replace(":", "_") + ".jsonl")
        newest = i == len(chunks) - 1
        if newest or not path.exists():
            path.write_bytes(fetch(f"{base}/api/v1/ml/dataset?chunk={urllib.request.quote(chunk['key'])}"))
        rows.extend(json.loads(line) for line in path.read_text().splitlines() if line.strip())
    print(f"downloaded {len(rows)} labeled samples from {len(chunks)} chunks ({index['pending']} still being followed)")
    return index["features"], rows


def frame(features: list[str], rows: list[dict]) -> pd.DataFrame:
    x = pd.DataFrame([{name: r["x"].get(name) for name in features} for r in rows], columns=features, dtype="float64")
    meta = pd.DataFrame(
        {
            "at": [r["at"] for r in rows],
            "mint": [r["mint"] for r in rows],
            "y": [int(r["y"]) for r in rows],
            "first": [r.get("first") for r in rows],
            "r60": [r.get("r60") for r in rows],
        }
    )
    df = pd.concat([x, meta], axis=1).sort_values("at").reset_index(drop=True)
    return df


def time_split(df: pd.DataFrame, start: float, end: float) -> pd.DataFrame:
    """Rows between two fractions of the timeline."""
    n = len(df)
    return df.iloc[int(n * start) : int(n * end)]


def embargo(train: pd.DataFrame, later: pd.DataFrame) -> pd.DataFrame:
    """Drops training rows whose label window overlaps the later set (no peeking)."""
    if later.empty:
        return train
    return train[train["at"] + HORIZON_MS < later["at"].min()]


def payoff(df: pd.DataFrame) -> np.ndarray:
    """Rough return of a trade on each sample: +20% on a win, -15% on a stop, else the 60-minute return; minus costs."""
    r60 = df["r60"].fillna(0).clip(-LOSS_DOWN, WIN_UP).to_numpy()
    out = np.where(df["y"] == 1, WIN_UP, np.where(df["first"] == "down", -LOSS_DOWN, r60))
    return out - COSTS


# -------------------------------------------------------------------- model


def to_atlas(booster: lgb.Booster, features: list[str]) -> list[dict]:
    """LightGBM trees as flat arrays (see model.js)."""
    trees = []
    for info in booster.dump_model()["tree_info"]:
        f, t, l, r, v, d, m = [], [], [], [], [], [], []

        def add(node: dict) -> int:
            i = len(l)
            for arr in (f, t, l, r, v, d, m):
                arr.append(None)
            if "leaf_value" in node:
                f[i], t[i], l[i], r[i], v[i], d[i], m[i] = 0, 0.0, -1, -1, float(node["leaf_value"]), 0, "-"
                return i
            if node.get("decision_type", "<=") != "<=":
                raise ValueError("only numeric <= splits are supported")
            f[i] = int(node["split_feature"])
            t[i] = float(node["threshold"])
            d[i] = 1 if node.get("default_left") else 0
            m[i] = {"NaN": "n", "Zero": "z"}.get(node.get("missing_type"), "-")
            v[i] = 0.0
            l[i] = add(node["left_child"])
            r[i] = add(node["right_child"])
            return i

        add(info["tree_structure"])
        trees.append({"f": f, "t": t, "l": l, "r": r, "v": v, "d": d, "m": m})
    return trees


def atlas_predict(trees: list[dict], x: np.ndarray, base: float = 0.0) -> np.ndarray:
    """The same evaluation as model.js, used to check the export."""
    out = np.full(len(x), base, dtype="float64")
    for k, row in enumerate(x):
        for tree in trees:
            i = 0
            while tree["l"][i] != -1:
                value = row[tree["f"][i]]
                rule = tree["m"][i]
                missing = value is None or math.isnan(value) or (rule == "z" and value == 0)
                if missing and rule == "-":
                    left = 0.0 <= tree["t"][i]
                elif missing:
                    left = tree["d"][i] == 1
                else:
                    left = value <= tree["t"][i]
                i = tree["l"][i] if left else tree["r"][i]
            out[k] += tree["v"][i]
    return 1 / (1 + np.exp(-out))


def choose_threshold(p: np.ndarray, y: np.ndarray, min_selected: int, target: float) -> float | None:
    """Lowest probability cut whose selected samples win at least `target` of the time."""
    for cut in np.unique(np.round(np.quantile(p, np.linspace(0.5, 0.995, 100)), 4)):
        chosen = p >= cut
        if chosen.sum() >= min_selected and y[chosen].mean() >= target:
            return float(cut)
    return None


def train(df: pd.DataFrame, features: list[str], seed: int) -> dict:
    test = time_split(df, 0.8, 1.0)
    fit_all = embargo(time_split(df, 0.0, 0.8), test)
    valid = time_split(fit_all, 0.82, 1.0)
    fit = embargo(time_split(fit_all, 0.0, 0.82), valid)
    params = {
        "objective": "binary",
        "learning_rate": 0.03,
        "num_leaves": 15,
        "min_data_in_leaf": 50,
        "feature_fraction": 0.8,
        "bagging_fraction": 0.8,
        "bagging_freq": 1,
        "lambda_l2": 1.0,
        "verbose": -1,
        "seed": seed,
    }
    booster = lgb.train(
        params,
        lgb.Dataset(fit[features], fit["y"], feature_name=features),
        num_boost_round=800,
        valid_sets=[lgb.Dataset(valid[features], valid["y"], feature_name=features)],
        callbacks=[lgb.early_stopping(50, verbose=False)],
    )
    rounds = max(booster.best_iteration or 0, 20)
    p_valid = booster.predict(valid[features], num_iteration=rounds)
    target = max(BREAK_EVEN + 0.05, valid["y"].mean() * 1.5)
    threshold = choose_threshold(p_valid, valid["y"].to_numpy(), max(30, len(valid) // 200), target)

    p_test = booster.predict(test[features], num_iteration=rounds)
    y_test = test["y"].to_numpy()
    pay = payoff(test)
    chosen = p_test >= (threshold if threshold is not None else 1.1)
    metrics = {
        "samples": int(len(df)),
        "train_samples": int(len(fit)),
        "test_samples": int(len(test)),
        "test_from": pd.to_datetime(test["at"].min(), unit="ms", utc=True).isoformat(),
        "base_rate": round(float(y_test.mean()), 4),
        "auc": round(float(roc_auc_score(y_test, p_test)), 4) if 0 < y_test.mean() < 1 else None,
        "rounds": int(rounds),
        "target_win_rate": round(float(target), 4),
        "selected": int(chosen.sum()),
        "selected_win_rate": round(float(y_test[chosen].mean()), 4) if chosen.any() else None,
        "selected_avg_payoff": round(float(pay[chosen].mean()), 4) if chosen.any() else None,
        "all_avg_payoff": round(float(pay.mean()), 4),
    }
    importance = dict(zip(features, booster.feature_importance("gain").round(1).tolist()))
    metrics["top_features"] = [k for k, _ in sorted(importance.items(), key=lambda kv: -kv[1])[:8]]

    # Final model: the same settings on all data, so the newest days count too.
    final = lgb.train(params, lgb.Dataset(df[features], df["y"], feature_name=features), num_boost_round=rounds)
    trees = to_atlas(final, features)
    sample = df[features].tail(500).to_numpy(dtype="float64")
    gap = float(np.max(np.abs(atlas_predict(trees, sample) - final.predict(df[features].tail(500)))))
    if gap > 1e-6:
        raise SystemExit(f"export check failed: JSON model differs from LightGBM by {gap}")

    usable = threshold is not None and (metrics["selected_avg_payoff"] or -1) > 0 and (metrics["auc"] or 0) >= 0.55
    notes = (
        "test period: the model's picks paid off on average"
        if usable
        else "not useful yet: on the test period its picks did not beat costs, so the threshold is set out of reach"
    )
    return {
        "kind": "atlas-gbdt",
        "version": time.strftime("%Y%m%d-%H%M", time.gmtime()),
        "created_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "label": f"price +{WIN_UP:.0%} before -{LOSS_DOWN:.0%} within 60 minutes",
        "features": features,
        "base": 0.0,
        "threshold": round(threshold, 4) if usable else 0.99,
        "usable": usable,
        "notes": notes,
        "metrics": metrics,
        "trees": trees,
    }


# ------------------------------------------------------------------ upload


def upload(base: str, model: dict) -> None:
    password = os.environ.get("ATLAS_ADMIN_PASSWORD")
    if not password:
        raise SystemExit("set ATLAS_ADMIN_PASSWORD to upload")
    jar = http.cookiejar.CookieJar()
    opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))
    csrf = json.loads(fetch(f"{base}/api/v1/auth/csrf", opener))["csrf_token"]
    headers = {"content-type": "application/json", "x-csrf-token": csrf, "origin": base}
    fetch(f"{base}/api/v1/auth/login", opener, json.dumps({"password": password}).encode(), headers)
    body = fetch(f"{base}/api/v1/ml/model", opener, json.dumps(model, separators=(",", ":")).encode(), headers, "PUT")
    print("installed:", json.loads(body)["model"]["version"])


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--url", default=DEFAULT_URL, help="deployment to read the dataset from and upload to")
    ap.add_argument("--jsonl", type=Path, help="train from a local JSONL file instead of downloading")
    ap.add_argument("--cache", type=Path, default=Path(__file__).parent / "data")
    ap.add_argument("--out", type=Path, default=Path(__file__).parent / "out" / "model.json")
    ap.add_argument("--min-rows", type=int, default=3000)
    ap.add_argument("--seed", type=int, default=7)
    ap.add_argument("--upload", action="store_true", help="install the model on --url (owner password required)")
    ap.add_argument("--force-upload", action="store_true", help="upload even when the model is not useful yet")
    args = ap.parse_args()

    if args.jsonl:
        rows = [json.loads(line) for line in args.jsonl.read_text().splitlines() if line.strip()]
        features = list(rows[0]["x"].keys()) if rows else []
    else:
        features, rows = download(args.url.rstrip("/"), args.cache)
    if len(rows) < args.min_rows:
        raise SystemExit(f"only {len(rows)} labeled samples; need {args.min_rows}. Let the bot collect for longer.")

    model = train(frame(features, rows), features, args.seed)
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(model, separators=(",", ":")))
    print(json.dumps({k: model[k] for k in ("version", "threshold", "usable", "notes", "metrics")}, indent=2))
    print(f"wrote {args.out} ({args.out.stat().st_size // 1024} KiB, {len(model['trees'])} trees)")
    if args.upload:
        if not model["usable"] and not args.force_upload:
            raise SystemExit("not uploaded: the model is not useful yet (use --force-upload to install it anyway)")
        upload(args.url.rstrip("/"), model)


if __name__ == "__main__":
    sys.exit(main())
