"""
SOLARTHERM v2.0 / DRDO — 12-Month NASA POWER Climatology Builder
Aggregates 2020-2025 daily NASA POWER records per site & month (Jan-Dec)
into data/ladakh_annual_climatology.json for full-year thermal & fuel autonomy modeling.
"""

import json
import os
import pandas as pd

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CSV_PATH = os.path.join(BASE_DIR, "data", "nasa_power_ladakh_2020_2025.csv")
OUT_PATH = os.path.join(BASE_DIR, "data", "ladakh_annual_climatology.json")

MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]


def main():
    df = pd.read_csv(CSV_PATH)
    sites_out = {}
    for site_id, sdf in df.groupby("site_id"):
        months = []
        for m in range(1, 13):
            mdf = sdf[sdf["month"] == m]
            months.append(
                {
                    "month": m,
                    "label": MONTH_NAMES[m - 1],
                    "meanMinTempC": round(float(mdf["t2m_min_c"].mean()), 1),
                    "meanMaxTempC": round(float(mdf["t2m_max_c"].mean()), 1),
                    "meanSolarKwhM2": round(float(mdf["ghi_kwh_m2_day"].mean()), 2),
                    "meanWindMs": round(float(mdf["wind_10m_ms"].mean()), 2),
                    "meanRhPct": round(float(mdf["rh_pct"].mean()), 1),
                }
            )
        sites_out[site_id] = {
            "id": site_id,
            "name": sdf["site_name"].iloc[0],
            "elevation": int(sdf["elevation_m"].iloc[0]),
            "months": months,
        }

    with open(OUT_PATH, "w", encoding="utf-8") as f:
        json.dump(
            {
                "source": "NASA POWER 2020-2025 Monthly Aggregation",
                "sites": sites_out,
            },
            f,
            indent=2,
        )
    print(f"Saved 12-month climatology -> {OUT_PATH} ({len(sites_out)} sites)")


if __name__ == "__main__":
    main()
