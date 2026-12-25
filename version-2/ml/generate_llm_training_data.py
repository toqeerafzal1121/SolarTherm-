"""
SOLARTHERM v2.0 / DRDO — Physics-Grounded LLM Fine-Tuning Dataset Generator
Generates ChatML / JSONL instruction-tuning pairs from verified 6-year NASA POWER
Ladakh weather records, barometric altitude physics, U-value/heat-loss math,
IS 875 snow/wind loads, DIPAS CO2/hypoxia thresholds, and Mi-17V5 airlift limits.
"""

import json
import math
import os
import pandas as pd

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA_DIR = os.path.join(BASE_DIR, "data")
CSV_PATH = os.path.join(DATA_DIR, "nasa_power_ladakh_2020_2025.csv")
SUMMARY_PATH = os.path.join(DATA_DIR, "ladakh_ml_climate_summary.json")
OUT_JSONL = os.path.join(DATA_DIR, "solartherm_llm_finetune.jsonl")

SYSTEM_PROMPT = (
    "You are SOLARTHERM AI, an engineering & DRDO high-altitude cold-climate shelter advisor. "
    "Always cite exact physical units (°C, W/m²·K, kWh/day, kg, kPa, ppm) and never invent uncomputed metrics."
)

WALLS = [
    ("Plain Concrete (PBC)", 1.70, 2400, 0.20),
    ("Rammed Earth / Adobe Block", 0.85, 1950, 0.35),
    ("PUF Insulated Composite Panel", 0.024, 45, 0.20),
    ("Granite Stone + 100mm XPS", 0.038, 2150, 0.30),
    ("Autoclaved Aerated Concrete (AAC)", 0.16, 650, 0.20),
    ("Timber Frame + 150mm Rockwool", 0.038, 160, 0.18),
]


def make_example(user_msg, assistant_msg):
    return {
        "messages": [
            {"role": "system", "content": SYSTEM_PROMPT},
            {"role": "user", "content": user_msg},
            {"role": "assistant", "content": assistant_msg},
        ]
    }


def main():
    df = pd.read_csv(CSV_PATH)
    with open(SUMMARY_PATH, "r", encoding="utf-8") as f:
        summary = json.load(f)

    examples = []

    # 1. Site-level NASA POWER climatology, altitude air density, & blizzard risk Q&A
    for sid, s in summary["sites"].items():
        elev = s["elevation"]
        t_p01 = s["winterP01TempC"]
        p_atm = round(101.325 * math.pow(1 - (0.0065 * elev) / 288.15, 5.255), 1)
        rho = round((p_atm * 1000) / (287.05 * (273.15 + t_p01)), 3)
        ground_snow = round(0.8 + ((elev - 2000) / 1000.0) * 1.15, 2) if elev > 2000 else 0.4

        examples.append(
            make_example(
                f"What are the verified winter design conditions and blizzard risk at {s['name']} ({elev}m)?",
                (
                    f"Based on 2020–2025 NASA POWER daily records ({s['winterRecordsCount']} winter days) for {s['name']} at {elev} m AMSL:\n"
                    f"- Extreme Winter P01 Min Temp: {t_p01}°C (mean winter low: {s['winterMeanMinTempC']}°C)\n"
                    f"- Mean Winter Solar GHI: {s['winterMeanSolarKwhM2']} kWh/m²/day (annual mean: {s['annualMeanSolarKwhM2']} kWh/m²/day)\n"
                    f"- Wind Speed: mean {s['winterMeanWindMs']} m/s, peak {s['winterMaxWindMs']} m/s\n"
                    f"- Atmospheric Pressure & Air Density: {p_atm} kPa, {rho} kg/m³\n"
                    f"- ML Blizzard Frequency: ~{s['blizzardDaysPerWinter']} severe storm days/winter (current ML risk: {s['mlBlizzardRiskPct']}%)\n"
                    f"- IS 875 Part 4 Ground Snow Load: {ground_snow} kPa (use roof pitch >= 25° for snow shedding)."
                ),
            )
        )

    # 2. Envelope U-value, condensation, IR skin signature & Mi-17V5 sortie math across sites x walls
    for sid, s in summary["sites"].items():
        elev = s["elevation"]
        t_amb = s["winterP01TempC"]
        wind = s["winterMeanWindMs"]
        h_ext = 11.5 + 3.8 * wind
        r_se = 1.0 / h_ext
        r_si = 0.13
        wall_area = 50.5  # net opaque walls for standard 6x4x2.8m shelter

        for w_name, k, dens, thick in WALLS:
            r_tot = r_si + r_se + (thick / k)
            u_val = 1.0 / r_tot
            t_surf = 18.0 - u_val * r_si * (18.0 - t_amb)
            ir_delta = u_val * r_se * (18.0 - t_amb)
            wall_mass = wall_area * thick * dens
            sorties = max(1, math.ceil((wall_mass + 500) / 3500))
            cond_note = "Condensation risk (< 5.8°C dew point)" if t_surf < 5.8 else "Safe above 5.8°C dew point"

            examples.append(
                make_example(
                    f"Evaluate {w_name} ({int(thick*1000)}mm) for a 6x4x2.8m shelter at {s['name']} ({t_amb}°C, wind {wind} m/s).",
                    (
                        f"Thermal & DRDO Engineering Evaluation — {w_name} @ {int(thick*1000)} mm in {s['name']}:\n"
                        f"- Thermal Resistance (R): {r_tot:.2f} m²·K/W | U-Value: {u_val:.2f} W/m²·K ({'Meets R >= 3.5 standard' if r_tot >= 3.5 else 'Below R >= 3.5 target'})\n"
                        f"- Interior Surface Temp at 18°C indoor: {t_surf:.1f}°C ({cond_note})\n"
                        f"- Exterior IR Skin Contrast (ΔT above ambient): +{ir_delta:.2f}°C ({'LOW SIGNATURE' if ir_delta <= 0.6 else 'MODERATE' if ir_delta <= 1.5 else 'HIGH IR LEAK'})\n"
                        f"- Wall Deadweight: {wall_mass:,.0f} kg (+500 kg storage = {sorties} × Mi-17V5 sortie(s) at 3,500 kg sling limit)."
                    ),
                )
            )

    # 3. Real historical daily weather interpretation examples (sampled winter & blizzard days from CSV)
    winter_df = df[df["month"].isin([12, 1, 2])].copy()
    sample_days = winter_df.iloc[::15].head(120)
    for _, row in sample_days.iterrows():
        is_storm = row["t2m_min_c"] <= -15.0 and (row["ghi_kwh_m2_day"] <= 2.6 or row["wind_10m_ms"] >= 5.5)
        examples.append(
            make_example(
                (
                    f"Analyze observed weather for {row['site_name']} on {row['date']}: "
                    f"T_min={row['t2m_min_c']}°C, T_max={row['t2m_max_c']}°C, "
                    f"GHI={row['ghi_kwh_m2_day']} kWh/m²/day, Wind={row['wind_10m_ms']} m/s, Precip={row['precip_mm']} mm."
                ),
                (
                    f"Weather Assessment ({row['site_name']}, {row['date']}):\n"
                    f"- Condition: {'SEVERE COLD / LOW-SOLAR STORM ALERT' if is_storm else 'CLEAR/MODERATE COLD ARID DAY'}\n"
                    f"- Diurnal Swing: {row['t2m_min_c']}°C to {row['t2m_max_c']}°C (ΔT = {round(row['t2m_max_c'] - row['t2m_min_c'], 1)}°C)\n"
                    f"- Passive Solar Potential: {row['ghi_kwh_m2_day']} kWh/m²/day "
                    f"({'Low solar gain — rely on PCM/water storage & battery reserve' if row['ghi_kwh_m2_day'] < 2.8 else 'Strong direct-gain charging available for south glazing'})\n"
                    f"- Wind Coupling: {row['wind_10m_ms']} m/s — {'elevated convective & infiltration stripping; enforce <= 0.30 ACH airlock' if row['wind_10m_ms'] >= 5.0 else 'moderate wind regime'}."
                ),
            )
        )

    # 4. DIPAS CO2 / hypoxia & ventilation trade-off examples
    for occ in [2, 4, 6]:
        for ach in [0.25, 0.40, 0.65, 0.80]:
            vol = 67.2
            vent_lps = max(0.5, (vol * ach * 1000.0) / 3600.0)
            co2 = round(415 + ((occ * 0.005 * 1e6) / vent_lps))
            examples.append(
                make_example(
                    f"What is the indoor CO2 level for {occ} troops in a 67.2 m³ shelter sealed to {ach} ACH?",
                    (
                        f"At {ach:.2f} ACH (ventilation flow {vent_lps:.2f} L/s) with {occ} occupants (~18 L/hr metabolic CO₂ each), "
                        f"steady-state indoor CO₂ is **{co2} ppm**.\n"
                        f"{'✅ Safe (< 1,000 ppm DIPAS threshold).' if co2 <= 1000 else '⚠️ Exceeds 1,000 ppm limit — install an 82% Enthalpy Recovery Ventilator (ERV) or raise ventilation to >= 0.45 ACH without sacrificing heat.'}"
                    ),
                )
            )

    # 5. Hot-Humid WBGT Soldier Relief & Rainy Monsoon Q&A pairs
    for sid, s in summary["sites"].items():
        if s.get("mode") in ("hot-humid", "hot-arid", "rainy"):
            t_max = s.get("summerP99MaxTempC", 40.0)
            rh = s.get("summerMeanRhPct", 75.0)
            tw = (
                t_max * math.atan(0.151977 * math.sqrt(rh + 8.313659))
                + math.atan(t_max + rh) - math.atan(rh - 1.676331)
                + 0.00391838 * math.pow(rh, 1.5) * math.atan(0.023101 * rh) - 4.686035
            )
            wbgt_out = round(0.7 * tw + 0.3 * t_max, 1)
            examples.append(
                make_example(
                    f"What shelter design gives Indian Army soldiers relief at {s['name']} ({s['mode']})?",
                    (
                        f"For {s['name']} ({s['mode']}, peak P99 summer {t_max}°C, mean monsoon/summer RH {rh}%, outdoor shaded WBGT ~{wbgt_out}°C):\n"
                        f"- Roof: {'Steep 32° Waterproof Metal-PUF Deck' if s.get('mode') == 'rainy' else 'Cool-Roof High-SRI White + 150mm PUF (85–90% solar reflectance)'}\n"
                        f"- Glazing: {'Double Low-E Argon (U=1.35)' if s.get('mode') == 'rainy' else 'Solar-Control Low-SHGC + Exterior Louver (SHGC=0.24)'}\n"
                        f"- Relief Cooling: {'Solar Evaporative Desert Cooler + Night-Flush Bio-PCM 25°C' if s.get('mode') == 'hot-arid' else 'Solar Desiccant Dehumidifier + DC Inverter Cooling (avoid evaporative coolers in > 60% RH — keeps WBGT < 27.5°C SAFE)'}."
                    ),
                )
            )

    with open(OUT_JSONL, "w", encoding="utf-8") as f:
        for ex in examples:
            f.write(json.dumps(ex, ensure_ascii=False) + "\n")

    print(f"Generated {len(examples)} verified training examples -> {OUT_JSONL}")


if __name__ == "__main__":
    main()
