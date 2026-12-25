# SOLARTHERM v2.0 — High-Altitude Passive Solar Shelter Digital Twin (DRDO)

Physics-based 3D Digital Twin, transient thermal modeling engine, NASA POWER ML weather predictor, and air-gapped local LLM intelligence platform for high-altitude cold-climate shelters (Ladakh / Karakoram / Siachen sectors).

## Key Engineering & Defense Capabilities
- **Physics & Solar Engine (`js/thermal-model.js`, `js/solar-engine.js`, `js/state.js`):**
  - Duffie-Beckman / Spencer solar geometry + Erbs DNI/DHI decomposition + snow albedo (`0.60`) per-surface irradiance transposition.
  - High-altitude barometric pressure & air density derating (`~66.5 kPa`, `~0.85 kg/m³` at 3,505 m).
  - Wind-coupled exterior convective film resistance (`h_ext = 11.5 + 3.8 * windSpeed`), wind-coupled infiltration (`ACH`), ground/permafrost floor coupling, and PCM apparent heat capacity modeling (`dt = 300 s`, Backward Euler room-air coupling).
  - **12-Month Seasonal Autonomy:** Full-year energy, kerosene savings (`L/yr`), and CO₂ mitigation (`t/yr`) across all 12 months.
- **Independent Model Validation (`js/validation.js`):**
  - Live **12-node 1D Crank-Nicolson Finite Difference Method (FDM)** transient wall conduction solver (`_solveTridiagonal` Thomas algorithm).
  - Closed-form 1D steady-state Fourier conduction error verification (`< 0.01%`) and 1-click ANSYS Mechanical APDL `.mac` (`SOLID70` / `SURF152`) script export.
- **DRDO Tactical Readiness & Multi-Objective Optimizer (`js/optimizer.js`, `js/report.js`):**
  - **72-Hour Blizzard Autonomy:** Storm stress test (`15%` GHI, `1.5×` wind speed, `-3°C` storm drop).
  - **DIPAS / IS 875 Checks:** Steady-state indoor CO₂ (`ppm`), exterior IR skin $\Delta T$ stealth rating, IS 875 Part 4 roof snow load, IS 875 Part 3 gust wind pressure, interior dew-point condensation risk, and `Mi-17V5` helicopter sorties (`3,500 kg` sling limit).
- **Real NASA POWER Dataset & ML Weather Models (`ml/`, `data/`):**
  - `data/nasa_power_ladakh_2020_2025.csv`: **13,152 daily records** (2020–2025 across Leh, Kargil, Diskit, Siachen Forward Post, Dras, Nyoma).
  - `ml/train_weather_model.py`: Trains `GradientBoostingRegressor` (out-of-sample 2024–2025 next-day $T_{\min}$ `MAE = 1.40°C`, `R² = 0.971`) and `RandomForestClassifier` (blizzard risk `93.4%` accuracy).
  - `POST /api/weather-ml/predict`: Live ML inference for any custom clicked GPS pin on the map.
- **Air-Gapped Local LLM Integration (`server.js`, `js/ai-agent.js`, `ml/Modelfile`):**
  - Grounded `POST /api/ai-chat` endpoint connecting to local **Ollama** (`127.0.0.1:11434`) with live simulation/weather/DRDO JSON context + standards RAG, with automatic deterministic fallback when Ollama is offline.
  - `data/solartherm_llm_finetune.jsonl`: **174 verified ChatML Q&A examples** generated from NASA POWER records and exact physics equations.

## Quick Start

```powershell
# 1. Start the server (http://localhost:3002)
npm start

# 2. Run automated engineering & regression test suite
npm test
```

## Optional: Enable Local Air-Gapped Ollama LLM
```powershell
ollama pull qwen2.5:7b
ollama create solartherm-drdo -f ml/Modelfile
ollama serve
npm start
```

## Optional: Retrain ML Weather Models or Stream IoT Telemetry
```powershell
# Re-fetch NASA POWER 2020-2025 records & retrain scikit-learn models
python ml\train_weather_model.py

# Build 12-month climatology summary
python ml\build_annual_climatology.py

# Stream sample IoT shelter telemetry to Digital Twin
python ml\push_iot_telemetry.py --once
```
