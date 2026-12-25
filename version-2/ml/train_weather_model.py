"""
SOLARTHERM v2.0 / DRDO — Real NASA POWER Weather Dataset Fetcher & ML Trainer
Fetches multi-year (2020-2025) daily NASA POWER MERRA-2/SYN1DEG meteorological data
for 6 Ladakh/Karakoram sectors, builds a verifiable CSV dataset, and trains
scikit-learn models for next-day minimum temperature & winter blizzard-risk prediction.
"""

import json
import math
import os
from datetime import datetime
import joblib
import numpy as np
import pandas as pd
import requests
from sklearn.ensemble import GradientBoostingRegressor, RandomForestClassifier
from sklearn.metrics import accuracy_score, f1_score, mean_absolute_error, mean_squared_error, r2_score

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA_DIR = os.path.join(BASE_DIR, "data")
ML_DIR = os.path.join(BASE_DIR, "ml")
os.makedirs(DATA_DIR, exist_ok=True)
os.makedirs(ML_DIR, exist_ok=True)

SITES = [
    {"id": "leh", "name": "Leh (Central Ladakh)", "lat": 34.1526, "lon": 77.5771, "elevation": 3505, "mode": "cold"},
    {"id": "kargil", "name": "Kargil (Suru Basin)", "lat": 34.5539, "lon": 76.1310, "elevation": 2676, "mode": "cold"},
    {"id": "diskit", "name": "Diskit / Nubra Valley", "lat": 34.5447, "lon": 77.5619, "elevation": 3048, "mode": "cold"},
    {"id": "siachen_type", "name": "Siachen Forward Post (5,400m)", "lat": 35.4000, "lon": 77.1000, "elevation": 5400, "mode": "snowy"},
    {"id": "dras", "name": "Dras (Second Coldest Inhabited)", "lat": 34.4293, "lon": 75.7601, "elevation": 3280, "mode": "snowy"},
    {"id": "nyoma", "name": "Nyoma (Changthang Plateau)", "lat": 33.1972, "lon": 78.6533, "elevation": 4180, "mode": "cold"},
    {"id": "tezpur", "name": "Tezpur / Assam Sector (Hot & Humid)", "lat": 26.6528, "lon": 92.7926, "elevation": 48, "mode": "hot-humid"},
    {"id": "bhuj_kutch", "name": "Rann of Kutch / Bhuj (Coastal Heat & Humid)", "lat": 23.2420, "lon": 69.6669, "elevation": 110, "mode": "hot-humid"},
    {"id": "jaisalmer", "name": "Jaisalmer / Thar Desert (Hot Arid)", "lat": 26.9157, "lon": 70.9083, "elevation": 225, "mode": "hot-arid"},
    {"id": "jammu_plains", "name": "Jammu / Akhnoor Forward Sector (Hot Sub-Tropical)", "lat": 32.7266, "lon": 74.8570, "elevation": 327, "mode": "hot-humid"},
    {"id": "cherrapunji_monsoon", "name": "Cherrapunji / NE Monsoon Sector (Heavy Rain)", "lat": 25.2702, "lon": 91.7323, "elevation": 1484, "mode": "rainy"},
]

NASA_URL = "https://power.larc.nasa.gov/api/temporal/daily/point"
PARAMS = "T2M_MIN,T2M_MAX,ALLSKY_SFC_SW_DWN,WS10M,RH2M,PRECTOTCORR"


def fetch_site_nasa_power(site, start="20200101", end="20251231"):
    query = {
        "parameters": PARAMS,
        "community": "RE",
        "longitude": site["lon"],
        "latitude": site["lat"],
        "start": start,
        "end": end,
        "format": "JSON",
    }
    resp = requests.get(NASA_URL, params=query, timeout=30)
    resp.raise_for_status()
    payload = resp.json()
    p = payload["properties"]["parameter"]
    grid_elev = payload["geometry"]["coordinates"][2]

    rows = []
    dates = sorted(p["T2M_MIN"].keys())
    for d_str in dates:
        t_min = p["T2M_MIN"][d_str]
        t_max = p["T2M_MAX"][d_str]
        ghi = p["ALLSKY_SFC_SW_DWN"][d_str]
        ws = p["WS10M"][d_str]
        rh = p["RH2M"][d_str]
        precip = p["PRECTOTCORR"][d_str]
        # Filter NASA POWER fill values (-999)
        if any(v is None or v <= -900 for v in (t_min, t_max, ghi, ws, rh, precip)):
            continue
        dt = datetime.strptime(d_str, "%Y%m%d")
        doy = dt.timetuple().tm_yday
        # Elevation lapse-rate adjustment from NASA MERRA-2 grid elevation to true station altitude
        # (-6.5 °C/km standard environmental lapse rate)
        lapse_adj = -6.5 * ((site["elevation"] - grid_elev) / 1000.0)
        rows.append(
            {
                "site_id": site["id"],
                "site_name": site["name"],
                "date": dt.strftime("%Y-%m-%d"),
                "year": dt.year,
                "month": dt.month,
                "doy": doy,
                "lat": site["lat"],
                "lon": site["lon"],
                "elevation_m": site["elevation"],
                "nasa_grid_elev_m": round(grid_elev, 1),
                "t2m_min_raw_c": round(t_min, 2),
                "t2m_max_raw_c": round(t_max, 2),
                "t2m_min_c": round(t_min + lapse_adj, 2),
                "t2m_max_c": round(t_max + lapse_adj, 2),
                "ghi_kwh_m2_day": round(ghi, 3),
                "wind_10m_ms": round(ws, 2),
                "rh_pct": round(rh, 1),
                "precip_mm": round(precip, 2),
            }
        )
    return rows


def build_features(df):
    df = df.sort_values(["site_id", "date"]).reset_index(drop=True)
    g = df.groupby("site_id")

    df["sin_doy"] = np.sin(2 * np.pi * df["doy"] / 365.25)
    df["cos_doy"] = np.cos(2 * np.pi * df["doy"] / 365.25)
    df["t_min_lag1"] = g["t2m_min_c"].shift(1)
    df["t_max_lag1"] = g["t2m_max_c"].shift(1)
    df["t_min_roll3"] = g["t2m_min_c"].transform(lambda s: s.shift(1).rolling(3).mean())
    df["ghi_lag1"] = g["ghi_kwh_m2_day"].shift(1)
    df["wind_lag1"] = g["wind_10m_ms"].shift(1)
    df["rh_lag1"] = g["rh_pct"].shift(1)
    df["precip_lag1"] = g["precip_mm"].shift(1)

    # Target 1: Next-day (current row) minimum temperature
    # Target 2: Winter blizzard / low-solar severe cold event
    df["blizzard_event"] = (
        (df["t2m_min_c"] <= -15.0)
        & ((df["ghi_kwh_m2_day"] <= 2.6) | (df["precip_mm"] >= 2.0) | (df["wind_10m_ms"] >= 5.5))
    ).astype(int)

    df_model = df.dropna().reset_index(drop=True)
    return df, df_model


def main():
    all_rows = []
    for site in SITES:
        print(f"Fetching NASA POWER 2020-2025 for {site['name']}...")
        rows = fetch_site_nasa_power(site)
        print(f"  -> {len(rows)} valid daily records")
        all_rows.extend(rows)

    df_raw = pd.DataFrame(all_rows)
    csv_path = os.path.join(DATA_DIR, "nasa_power_ladakh_2020_2025.csv")
    df_raw.to_csv(csv_path, index=False)
    print(f"Saved dataset: {csv_path} ({len(df_raw)} rows)")

    df_full, df_model = build_features(df_raw)

    feature_cols = [
        "lat",
        "lon",
        "elevation_m",
        "sin_doy",
        "cos_doy",
        "t_min_lag1",
        "t_max_lag1",
        "t_min_roll3",
        "ghi_lag1",
        "wind_lag1",
        "rh_lag1",
        "precip_lag1",
    ]

    # Chronological train/test split: 2020-2023 train, 2024-2025 out-of-sample test
    train_df = df_model[df_model["year"] <= 2023]
    test_df = df_model[df_model["year"] >= 2024]

    X_train, y_train_t = train_df[feature_cols], train_df["t2m_min_c"]
    X_test, y_test_t = test_df[feature_cols], test_df["t2m_min_c"]

    reg = GradientBoostingRegressor(
        n_estimators=180,
        max_depth=4,
        learning_rate=0.06,
        subsample=0.85,
        random_state=42,
    )
    reg.fit(X_train, y_train_t)
    preds_t = reg.predict(X_test)

    t_mae = float(mean_absolute_error(y_test_t, preds_t))
    t_rmse = float(math.sqrt(mean_squared_error(y_test_t, preds_t)))
    t_r2 = float(r2_score(y_test_t, preds_t))

    # Blizzard / severe winter event classifier
    y_train_b = train_df["blizzard_event"]
    y_test_b = test_df["blizzard_event"]
    clf = RandomForestClassifier(
        n_estimators=160,
        max_depth=8,
        class_weight="balanced",
        random_state=42,
    )
    clf.fit(X_train, y_train_b)
    preds_b = clf.predict(X_test)
    b_acc = float(accuracy_score(y_test_b, preds_b))
    b_f1 = float(f1_score(y_test_b, preds_b, zero_division=0))

    # Save trained pipeline bundle
    model_path = os.path.join(ML_DIR, "weather_model.joblib")
    joblib.dump(
        {
            "temp_regressor": reg,
            "blizzard_classifier": clf,
            "feature_cols": feature_cols,
            "trained_at": datetime.utcnow().isoformat() + "Z",
        },
        model_path,
    )

    # Summarize verified 6-year climatology & ML forecasts per site (winter + summer/monsoon)
    site_summaries = {}
    for site in SITES:
        sdf = df_full[df_full["site_id"] == site["id"]]
        winter = sdf[sdf["month"].isin([12, 1, 2])]
        summer = sdf[sdf["month"].isin([5, 6, 7, 8])]
        latest = df_model[df_model["site_id"] == site["id"]].iloc[-1:]
        ml_next_tmin = float(reg.predict(latest[feature_cols])[0])
        ml_blizz_prob = float(clf.predict_proba(latest[feature_cols])[0][1])

        site_summaries[site["id"]] = {
            "id": site["id"],
            "name": site["name"],
            "mode": site["mode"],
            "elevation": site["elevation"],
            "recordsCount": int(len(sdf)),
            "winterRecordsCount": int(len(winter)),
            "winterP01TempC": round(float(np.percentile(winter["t2m_min_c"], 1)), 1),
            "winterMeanMinTempC": round(float(winter["t2m_min_c"].mean()), 1),
            "winterMeanMaxTempC": round(float(winter["t2m_max_c"].mean()), 1),
            "summerP99MaxTempC": round(float(np.percentile(summer["t2m_max_c"], 99)), 1),
            "summerMeanRhPct": round(float(summer["rh_pct"].mean()), 1),
            "winterMeanSolarKwhM2": round(float(winter["ghi_kwh_m2_day"].mean()), 2),
            "annualMeanSolarKwhM2": round(float(sdf["ghi_kwh_m2_day"].mean()), 2),
            "winterMeanWindMs": round(float(winter["wind_10m_ms"].mean()), 2),
            "winterMaxWindMs": round(float(winter["wind_10m_ms"].max()), 2),
            "blizzardDaysPerWinter": round(float(winter["blizzard_event"].sum() / 6.0), 1),
            "mlPredictedNextDayMinC": round(ml_next_tmin, 1),
            "mlBlizzardRiskPct": round(ml_blizz_prob * 100.0, 1),
        }

    summary_payload = {
        "dataset": {
            "source": "NASA POWER Daily API (MERRA-2 / SYN1DEG)",
            "period": "2020-01-01 to 2025-12-31",
            "totalRecords": int(len(df_raw)),
            "trainRecords": int(len(train_df)),
            "testRecords": int(len(test_df)),
            "csvPath": "data/nasa_power_ladakh_2020_2025.csv",
        },
        "mlMetrics": {
            "tempModel": "GradientBoostingRegressor (out-of-sample 2024-2025)",
            "tempMAE_C": round(t_mae, 2),
            "tempRMSE_C": round(t_rmse, 2),
            "tempR2": round(t_r2, 4),
            "blizzardModel": "RandomForestClassifier (out-of-sample 2024-2025)",
            "blizzardAccuracyPct": round(b_acc * 100.0, 1),
            "blizzardF1": round(b_f1, 3),
        },
        "sites": site_summaries,
    }

    summary_path = os.path.join(DATA_DIR, "ladakh_ml_climate_summary.json")
    with open(summary_path, "w", encoding="utf-8") as f:
        json.dump(summary_payload, f, indent=2)

    print("ML Evaluation (Out-of-sample 2024-2025):")
    print(f"  Next-Day T_min GBR -> MAE: {t_mae:.2f}°C | RMSE: {t_rmse:.2f}°C | R2: {t_r2:.4f}")
    print(f"  Blizzard Risk RFC  -> Acc: {b_acc*100:.1f}% | F1: {b_f1:.3f}")
    print(f"Saved ML summary: {summary_path}")


if __name__ == "__main__":
    main()
