"""Feature extraction and validation helpers for ReconAI 2.0 ML anomaly detection."""

from __future__ import annotations

import numpy as np
import pandas as pd

FEATURE_COLUMNS = [
    "amount_paise",
    "fee_paise",
    "tax_paise",
    "fee_pct",
    "refund_ratio",
    "settlement_delay_hours",
    "hour_utc",
    "day_of_week_utc",
]


def validate_and_extract_features(df: pd.DataFrame) -> tuple[pd.DataFrame, pd.Series]:
    """Validate required numeric feature columns and return clean feature matrix + valid mask."""
    missing = [c for c in FEATURE_COLUMNS if c not in df.columns]
    if missing:
        raise ValueError(f"Missing required ML feature columns: {missing}")

    numeric_df = df[FEATURE_COLUMNS].apply(pd.to_numeric, errors="coerce")
    finite_mask = np.isfinite(numeric_df.to_numpy(dtype=float)).all(axis=1)
    non_negative_mask = (numeric_df >= 0).all(axis=1)
    valid_mask = pd.Series(finite_mask, index=df.index) & non_negative_mask
    return numeric_df.loc[valid_mask].copy(), valid_mask


def time_based_split(
    df: pd.DataFrame,
    timestamp_col: str = "timestamp",
    train_ratio: float = 0.7,
    val_ratio: float = 0.15,
) -> tuple[pd.DataFrame, pd.DataFrame, pd.DataFrame]:
    """Chronological split preventing future observations from leaking into training."""
    if timestamp_col not in df.columns:
        raise ValueError(f"Timestamp column '{timestamp_col}' required for time-based split")
    ordered = df.copy()
    ordered[timestamp_col] = pd.to_datetime(ordered[timestamp_col], utc=True, errors="raise")
    ordered = ordered.sort_values(timestamp_col, kind="mergesort").reset_index(drop=True)

    n = len(ordered)
    if n < 10:
        raise ValueError(f"Insufficient records ({n}) for chronological train/val/test split")

    train_end = int(n * train_ratio)
    val_end = int(n * (train_ratio + val_ratio))
    return ordered.iloc[:train_end].copy(), ordered.iloc[train_end:val_end].copy(), ordered.iloc[val_end:].copy()


def normalize_decision_scores(raw_scores: np.ndarray, min_score: float, max_score: float) -> np.ndarray:
    """Convert IsolationForest decision_function (lower=more anomalous) to [0, 1] risk score."""
    if max_score <= min_score:
        return np.full_like(raw_scores, 0.5, dtype=float)
    inverted = (max_score - raw_scores) / (max_score - min_score)
    return np.clip(inverted, 0.0, 1.0)


def categorize_risk(score: float) -> str:
    if score >= 0.75:
        return "HIGH"
    if score >= 0.45:
        return "MEDIUM"
    return "LOW"
