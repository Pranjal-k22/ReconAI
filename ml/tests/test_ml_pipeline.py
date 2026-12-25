"""Unit tests for the ReconAI 2.0 experimental ML anomaly detection pipeline."""

from __future__ import annotations

import sys
import tempfile
import unittest
from pathlib import Path

import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from features import FEATURE_COLUMNS, time_based_split, validate_and_extract_features  # noqa: E402
from train import train_and_evaluate  # noqa: E402


class TestMlPipeline(unittest.TestCase):
    def _sample_df(self) -> pd.DataFrame:
        rows = []
        for i in range(40):
            is_anom = 1 if i in (10, 35, 38) else 0
            rows.append(
                {
                    "id": f"PAY-{i}",
                    "timestamp": f"2026-10-{(i % 28) + 1:02d}T10:00:00Z",
                    "amount_paise": 9000000 if is_anom else 100000 + i * 500,
                    "fee_paise": 200000 if is_anom else 2000 + i * 10,
                    "tax_paise": 36000 if is_anom else 360 + i * 2,
                    "fee_pct": 8.0 if is_anom else 2.0,
                    "refund_ratio": 0.0,
                    "settlement_delay_hours": 120.0 if is_anom else 18.0,
                    "hour_utc": 10,
                    "day_of_week_utc": i % 7,
                    "synthetic_is_anomaly": is_anom,
                }
            )
        return pd.DataFrame(rows)

    def test_validate_rejects_missing_column(self) -> None:
        df = self._sample_df().drop(columns=["fee_pct"])
        with self.assertRaises(ValueError):
            validate_and_extract_features(df)

    def test_validate_filters_negative_and_non_finite(self) -> None:
        df = self._sample_df()
        df.loc[0, "amount_paise"] = -5
        df.loc[1, "fee_pct"] = float("nan")
        clean, mask = validate_and_extract_features(df)
        self.assertEqual(len(clean), len(df) - 2)
        self.assertFalse(mask.iloc[0])
        self.assertFalse(mask.iloc[1])

    def test_time_based_split_is_chronological(self) -> None:
        df = self._sample_df()
        tr, va, te = time_based_split(df)
        self.assertLessEqual(tr["timestamp"].max(), va["timestamp"].min())
        self.assertLessEqual(va["timestamp"].max(), te["timestamp"].min())
        self.assertEqual(len(tr) + len(va) + len(te), len(df))

    def test_reproducible_training_and_artifact_creation(self) -> None:
        df = self._sample_df()
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            ds = tmp_path / "ml_features.csv"
            df.to_csv(ds, index=False)
            ev1 = train_and_evaluate(ds, tmp_path / "art1", tmp_path / "rep1", random_seed=42)
            ev2 = train_and_evaluate(ds, tmp_path / "art2", tmp_path / "rep2", random_seed=42)
            self.assertEqual(ev1["scoreDistributionTest"], ev2["scoreDistributionTest"])
            self.assertEqual(ev1["features"], FEATURE_COLUMNS)
            self.assertTrue((tmp_path / "art1" / "isolation_forest_v1.joblib").exists())
            self.assertFalse(ev1["productionReady"])
            self.assertTrue(ev1["advisoryOnly"])


if __name__ == "__main__":
    unittest.main()
