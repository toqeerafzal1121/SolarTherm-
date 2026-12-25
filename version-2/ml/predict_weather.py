"""
SOLARTHERM v2.0 / DRDO — Live ML Weather Inference
Reads JSON payload from stdin, runs trained GradientBoostingRegressor &
RandomForestClassifier (ml/weather_model.joblib), and prints JSON prediction.
"""

import json
import math
import os
import sys
from datetime import datetime
import joblib
import pandas as pd

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MODEL_PATH = os.path.join(BASE_DIR, "ml", "weather_model.joblib")


def main():
    raw = sys.stdin.read().strip()
    if not raw:
        print(json.dumps({"error": "Empty input"}))
        return
    req = json.loads(raw)

    bundle = joblib.load(MODEL_PATH)
    reg = bundle["temp_regressor"]
    clf = bundle["blizzard_classifier"]
    feature_cols = bundle["feature_cols"]

    doy = int(req.get("doy") or datetime.now().timetuple().tm_yday)
    sin_doy = math.sin(2 * math.pi * doy / 365.25)
    cos_doy = math.cos(2 * math.pi * doy / 365.25)

    t_min = float(req.get("t_min", -18.0))
    t_max = float(req.get("t_max", t_min + 10.0))

    row = {
        "lat": float(req.get("lat", 34.1526)),
        "lon": float(req.get("lon", 77.5771)),
        "elevation_m": float(req.get("elevation", 3505)),
        "sin_doy": sin_doy,
        "cos_doy": cos_doy,
        "t_min_lag1": t_min,
        "t_max_lag1": t_max,
        "t_min_roll3": float(req.get("t_min_roll3", t_min)),
        "ghi_lag1": float(req.get("ghi_kwh", 4.5)),
        "wind_lag1": float(req.get("wind_ms", 3.5)),
        "rh_lag1": float(req.get("rh_pct", 42.0)),
        "precip_lag1": float(req.get("precip_mm", 0.2)),
    }

    X = pd.DataFrame([row])[feature_cols]
    pred_tmin = float(reg.predict(X)[0])
    blizz_prob = float(clf.predict_proba(X)[0][1])

    print(
        json.dumps(
            {
                "predictedNextDayMinC": round(pred_tmin, 1),
                "blizzardRiskPct": round(blizz_prob * 100.0, 1),
                "model": "GradientBoostingRegressor + RandomForestClassifier",
            }
        )
    )


if __name__ == "__main__":
    main()
