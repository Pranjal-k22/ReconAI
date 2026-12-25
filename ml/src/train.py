"""Reproducible time-split Isolation Forest training & honest evaluation script."""

from __future__ import annotations

import argparse
import json
from datetime import datetime, timezone
from pathlib import Path

import joblib
import numpy as np
import pandas as pd
from sklearn.ensemble import IsolationForest
from sklearn.metrics import confusion_matrix, f1_score, precision_score, recall_score
from sklearn.preprocessing import StandardScaler

try:
    from .features import (
        FEATURE_COLUMNS,
        categorize_risk,
        normalize_decision_scores,
        time_based_split,
        validate_and_extract_features,
    )
except ImportError:
    from features import (
        FEATURE_COLUMNS,
        categorize_risk,
        normalize_decision_scores,
        time_based_split,
        validate_and_extract_features,
    )


def train_and_evaluate(
    dataset_path: Path,
    artifact_dir: Path,
    report_dir: Path,
    model_version: str = "isolation_forest_v1",
    contamination: float = 0.12,
    random_seed: int = 42,
) -> dict:
    raw_df = pd.read_csv(dataset_path)
    total_input = len(raw_df)

    _, valid_mask = validate_and_extract_features(raw_df)
    clean_df = raw_df.loc[valid_mask].copy().reset_index(drop=True)
    usable_records = len(clean_df)
    rejected_records = total_input - usable_records

    train_df, val_df, test_df = time_based_split(clean_df, timestamp_col="timestamp")

    X_train, _ = validate_and_extract_features(train_df)
    X_val, _ = validate_and_extract_features(val_df)
    X_test, _ = validate_and_extract_features(test_df)

    scaler = StandardScaler()
    X_train_scaled = scaler.fit_transform(X_train)
    X_val_scaled = scaler.transform(X_val)
    X_test_scaled = scaler.transform(X_test)

    model = IsolationForest(
        n_estimators=200,
        contamination=contamination,
        random_state=random_seed,
        n_jobs=1,
    )
    model.fit(X_train_scaled)

    train_raw = model.decision_function(X_train_scaled)
    val_raw = model.decision_function(X_val_scaled)
    test_raw = model.decision_function(X_test_scaled)

    min_score = float(np.min(train_raw))
    max_score = float(np.max(train_raw))

    test_scores = normalize_decision_scores(test_raw, min_score, max_score)
    test_preds = (model.predict(X_test_scaled) == -1).astype(int)

    evaluation: dict = {
        "modelVersion": model_version,
        "datasetPath": str(dataset_path),
        "datasetLabel": "SYNTHETIC_DEVELOPMENT_ONLY",
        "trainedAtUtc": datetime.now(timezone.utc).isoformat(),
        "inputRecords": total_input,
        "usableRecords": usable_records,
        "rejectedRecords": rejected_records,
        "features": FEATURE_COLUMNS,
        "contamination": contamination,
        "randomSeed": random_seed,
        "splitWindows": {
            "train": {"count": len(train_df), "start": str(train_df["timestamp"].min()), "end": str(train_df["timestamp"].max())},
            "validation": {"count": len(val_df), "start": str(val_df["timestamp"].min()), "end": str(val_df["timestamp"].max())},
            "test": {"count": len(test_df), "start": str(test_df["timestamp"].min()), "end": str(test_df["timestamp"].max())},
        },
        "scoreDistributionTest": {
            "min": round(float(np.min(test_scores)), 4),
            "median": round(float(np.median(test_scores)), 4),
            "p90": round(float(np.percentile(test_scores, 90)), 4),
            "max": round(float(np.max(test_scores)), 4),
        },
        "flaggedPctTest": round(float(np.mean(test_preds) * 100.0), 2),
        "riskCategoryCountsTest": {
            "LOW": int(sum(categorize_risk(float(s)) == "LOW" for s in test_scores)),
            "MEDIUM": int(sum(categorize_risk(float(s)) == "MEDIUM" for s in test_scores)),
            "HIGH": int(sum(categorize_risk(float(s)) == "HIGH" for s in test_scores)),
        },
        "advisoryOnly": True,
        "productionReady": False,
    }

    if "synthetic_is_anomaly" in test_df.columns:
        y_true = test_df["synthetic_is_anomaly"].astype(int).to_numpy()
        tn, fp, fn, tp = confusion_matrix(y_true, test_preds, labels=[0, 1]).ravel()
        fpr = fp / (fp + tn) if (fp + tn) > 0 else 0.0
        evaluation["syntheticLabelEvaluation"] = {
            "note": "Evaluated ONLY against synthetic generator labels. Does NOT establish real-world production precision/recall.",
            "precision": round(float(precision_score(y_true, test_preds, zero_division=0)), 4),
            "recall": round(float(recall_score(y_true, test_preds, zero_division=0)), 4),
            "f1Score": round(float(f1_score(y_true, test_preds, zero_division=0)), 4),
            "falsePositiveRate": round(float(fpr), 4),
            "confusionMatrix": {"tn": int(tn), "fp": int(fp), "fn": int(fn), "tp": int(tp)},
        }
    else:
        evaluation["labelEvaluationNote"] = (
            "No verified labels present; precision, recall, and accuracy cannot be established."
        )

    artifact_dir.mkdir(parents=True, exist_ok=True)
    report_dir.mkdir(parents=True, exist_ok=True)

    bundle = {
        "modelVersion": model_version,
        "features": FEATURE_COLUMNS,
        "scaler": scaler,
        "model": model,
        "minScore": min_score,
        "maxScore": max_score,
        "advisoryOnly": True,
        "trainedAtUtc": evaluation["trainedAtUtc"],
    }
    joblib.dump(bundle, artifact_dir / f"{model_version}.joblib")
    (report_dir / "evaluation.json").write_text(json.dumps(evaluation, indent=2), encoding="utf-8")
    return evaluation


def main() -> None:
    parser = argparse.ArgumentParser(description="Train experimental ReconAI Isolation Forest model")
    parser.add_argument("--dataset", required=True, help="Path to ml_features.csv")
    parser.add_argument("--artifact-dir", default="ml/artifacts")
    parser.add_argument("--report-dir", default="ml/reports")
    parser.add_argument("--model-version", default="isolation_forest_v1")
    parser.add_argument("--contamination", type=float, default=0.12)
    parser.add_argument("--seed", type=int, default=42)
    args = parser.parse_args()

    result = train_and_evaluate(
        dataset_path=Path(args.dataset),
        artifact_dir=Path(args.artifact_dir),
        report_dir=Path(args.report_dir),
        model_version=args.model_version,
        contamination=args.contamination,
        random_seed=args.seed,
    )
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
