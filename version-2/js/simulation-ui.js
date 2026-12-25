/**
 * SOLARTHERM v2.0 - Simulation UI Controller
 * Manages simulation lifecycle, Chart.js multi-variable plots,
 * physical metrics, and thermal energy balance readouts.
 */

class SimulationUI {
  constructor() {
    this.tempChart = null;
    this.energyChart = null;
    this.storageChart = null;
    this.annualChart = null;
    this.extreme7dChart = null;
    this.annualClimatology = null;
    this.isRunning = false;

    this.initEventListeners();
    this._loadAnnualClimatology();
  }

  async _loadAnnualClimatology() {
    if (typeof fetch !== 'function') return;
    try {
      const resp = await fetch('/api/weather-annual');
      if (resp.ok) {
        this.annualClimatology = await resp.json();
      }
    } catch (e) { /* standalone fallback */ }
  }

  initEventListeners() {
    const runBtns = [document.getElementById('btnRunSimHeader'), document.getElementById('btnRunSimMain')];
    runBtns.forEach(btn => {
      if (btn) {
        btn.addEventListener('click', () => this.runSimulation());
      }
    });

    // Auto-run simulation when switching to Simulation tab if no results exist
    window.state.subscribe((st, key) => {
      if (key === 'activeTab' && st.activeTab === 'simulation' && !st.simulationResults) {
        this.runSimulation();
      }
    });
  }

  runSimulation() {
    if (this.isRunning) return;
    this.isRunning = true;

    // Update status badge
    window.state.modelStatus = 'RUNNING TRANSIENT MODEL';
    const statusEl = document.getElementById('globalModelStatusBadge');
    if (statusEl) {
      statusEl.className = 'status-badge status-running';
      statusEl.textContent = 'RUNNING TRANSIENT MODEL...';
    }

    const runBtn = document.getElementById('btnRunSimMain');
    if (runBtn) {
      runBtn.innerHTML = '<span class="spinner"></span> Solving Transient ODEs...';
      runBtn.disabled = true;
    }

    // Simulate transient computation delay (400ms) for realistic UX
    setTimeout(() => {
      const results = window.thermalEngine.run24HourTransient(
        window.state.shelterDesign,
        window.state.climateProfile
      );

      window.state.simulationResults = results;
      window.state.modelStatus = 'SIMULATION COMPLETE';

      if (statusEl) {
        statusEl.className = 'status-badge status-complete';
        statusEl.textContent = 'SIMULATION COMPLETE';
      }

      if (runBtn) {
        runBtn.innerHTML = '▶ Re-run Simulation';
        runBtn.disabled = false;
      }

      this.isRunning = false;
      this.renderResults(results);

      // ── AD Recommendations: analyse design & render ──
      try {
        if (!window._adRec) window._adRec = new window.ADRecommendations();
        const rec = window._adRec.analyse(
          window.state.shelterDesign,
          window.state.climateProfile,
          results
        );
        window._adRec.render(rec);
        const badge = document.getElementById('recAIBadge');
        if (badge) {
          badge.textContent = window._adRec.aiAgentAvailable ? 'AI Agent' : 'Rule Engine';
          badge.className = 'rec-ai-badge ' + (window._adRec.aiAgentAvailable ? 'ai-active' : '');
        }
      } catch (e) {
        console.warn('[AD-REC] Recommendation error:', e);
      }
    }, 450);
  }

  renderResults(results) {
    const s = results.summary;
    const ts = results.timeSeries;

    // 1. Key Metrics Cards (adapts labels dynamically between Cold Heating & Hot-Humid Relief modes)
    const setTxt = (id, val, newLabel) => {
      const el = document.getElementById(id);
      if (el) {
        el.textContent = val;
        if (newLabel && el.previousElementSibling) {
          el.previousElementSibling.textContent = newLabel;
        }
      }
    };

    const c = window.state.climateProfile;
    const subEl = document.querySelector('#view-simulation .screen-sub');
    if (subEl && c) {
      const modeDesc = s.isRainyClimate
        ? '24-hour monsoon humidity & dehumidification balance'
        : s.isHotClimate
          ? '24-hour hot-climate heat stress & soldier relief balance'
          : '24-hour diurnal cold-climate energy balance';
      subEl.textContent = `Lumped-capacitance ${modeDesc} at ${c.name} (${c.elevation.toLocaleString()}m).`;
    }

    if (s.isHotClimate) {
      setTxt('simMinTemp', `${s.peakIndoorWBGT}°C`, 'Peak Indoor WBGT');
      setTxt('simMaxTemp', `${s.maxIndoor}°C (Δ -${s.heatReliefDeltaC}°C)`, 'Peak Indoor Temp');
      setTxt('simSolarGain', `${s.totalSolarKWh} kWh/day`, 'Solar Heat Load');
      setTxt('simHeatLoss', `${s.wbgtRiskLevel}`, 'Soldier Stress Status');
      setTxt('simAuxEnergy', `${s.totalAuxHeatingKWh} kWh/day`, 'Cooling Power Req.');
      setTxt('simKeroseneSaved', `${s.keroseneSavedLiters} L/day`, 'Diesel Genset Saved');
      setTxt('simComfortHours', `${s.comfortHours} / 24 hrs`, 'Relief Hours (≤27.5°C)');
    } else if (s.isRainyClimate) {
      setTxt('simMinTemp', `${s.minIndoor}°C`, 'Min Indoor Temp');
      setTxt('simMaxTemp', `${s.maxIndoor}°C (WBGT ${s.peakIndoorWBGT}°C)`, 'Peak Indoor / WBGT');
      setTxt('simSolarGain', `${s.totalSolarKWh} kWh/day`, 'Monsoon Solar Gain');
      setTxt('simHeatLoss', `${s.wbgtRiskLevel}`, 'Moisture / Stress');
      setTxt('simAuxEnergy', `${s.totalAuxHeatingKWh} kWh/day`, 'Dehumidifier Power');
      setTxt('simKeroseneSaved', `${s.keroseneSavedLiters} L/day`, 'Diesel Genset Saved');
      setTxt('simComfortHours', `${s.comfortHours} / 24 hrs`, 'Comfort Hours');
    } else {
      setTxt('simMinTemp', `${s.minIndoor > 0 ? '+' : ''}${s.minIndoor}°C`, 'Minimum Indoor Temp');
      setTxt('simMaxTemp', `+${s.maxIndoor}°C`, 'Peak Daytime Temp');
      setTxt('simSolarGain', `${s.totalSolarKWh} kWh/day`, 'Solar Heat Captured');
      setTxt('simHeatLoss', `${s.totalEnvLossKWh} kWh/day`, 'Envelope Heat Loss');
      setTxt('simAuxEnergy', `${s.totalAuxHeatingKWh} kWh/day`, 'Aux Heating Needed');
      setTxt('simKeroseneSaved', `${s.keroseneSavedLiters} L/day`, 'Kerosene Avoided');
      setTxt('simComfortHours', `${s.comfortHours} / 24 hrs`);
    }

    // 2. Render Charts using Chart.js
    this.renderTemperatureChart(ts);
    this.renderEnergyFluxChart(ts);
    this.renderStorageChart(ts);
    this.renderDrdoTacticalPanel(results);
    this.renderAnnualSeasonalPanel();
    this.render7DayExtremeChart();
  }

  renderAnnualSeasonalPanel() {
    if (!window.thermalEngine || typeof window.thermalEngine.runAnnual12MonthSimulation !== 'function') return;
    const d = window.state.shelterDesign;
    const c = window.state.climateProfile;
    const siteMonths = (this.annualClimatology && this.annualClimatology.sites && this.annualClimatology.sites[c.id])
      ? this.annualClimatology.sites[c.id].months
      : null;

    const annual = window.thermalEngine.runAnnual12MonthSimulation(d, c, siteMonths);
    window.state.annualResults = annual;

    const badge = document.getElementById('annualSummaryBadge');
    if (badge) badge.textContent = `${annual.annualSavingsPct}% ANNUAL SAVINGS`;

    const statsEl = document.getElementById('annualSummaryStats');
    if (statsEl) {
      statsEl.innerHTML = `
        <span>Annual Aux Heating: <strong style="color:#f59e0b;">${annual.annualAuxKWh.toLocaleString()} kWh/yr</strong></span>
        <span>Annual Solar Gain: <strong style="color:#38bdf8;">${annual.annualSolarKWh.toLocaleString()} kWh/yr</strong></span>
        <span>Kerosene Avoided: <strong style="color:#10b981;">${annual.keroseneSavedLitersYr.toLocaleString()} L/yr</strong></span>
        <span>CO₂ Mitigated: <strong style="color:#10b981;">${annual.co2AvoidedTonnesYr} t/yr</strong></span>
        <span>Worst Month: <strong style="color:var(--text-primary);">${annual.worstMonth} (${annual.worstMinIndoorC}°C min)</strong></span>
      `;
    }

    const ctx = document.getElementById('chartAnnualSeasonal');
    if (!ctx || !window.Chart) return;
    if (this.annualChart) this.annualChart.destroy();

    const ct = window.getChartTheme ? window.getChartTheme() : { text: '#cbd5e1', muted: '#94a3b8', grid: '#1e293b' };
    this.annualChart = new Chart(ctx, {
      type: 'bar',
      data: {
        labels: annual.monthly.map(m => m.label),
        datasets: [
          {
            label: 'Monthly Aux Heating (kWh)',
            data: annual.monthly.map(m => m.auxKWh),
            backgroundColor: 'rgba(245, 158, 11, 0.78)',
            borderRadius: 4
          },
          {
            label: 'Monthly Solar Gain (kWh)',
            data: annual.monthly.map(m => m.solarKWh),
            backgroundColor: 'rgba(56, 189, 248, 0.72)',
            borderRadius: 4
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { labels: { color: ct.text, font: { size: 11 } } } },
        scales: {
          x: { grid: { color: ct.grid }, ticks: { color: ct.muted } },
          y: { grid: { color: ct.grid }, ticks: { color: ct.muted, callback: v => `${v} kWh` } }
        }
      }
    });
  }

  async renderDrdoTacticalPanel(results) {
    const grid = document.getElementById('drdoTacticalGrid');
    const badge = document.getElementById('drdoReadinessBadge');
    if (!grid || !window.thermalEngine) return;

    const d = window.state.shelterDesign;
    const c = window.state.climateProfile;
    const eng = window.state.getComputedEngineering(d, c);
    const drdo = window.thermalEngine.runBlizzardAutonomy72h(d, c);
    const struct = window.thermalEngine.evaluateStructuralAndSafety(d, c);
    const seq7d = window.thermalEngine.run7DayExtremeSequence ? window.thermalEngine.run7DayExtremeSequence(d, c) : null;

    let iotResidualHtml = 'Offline / Not Connected';
    if (typeof fetch === 'function') {
      try {
        const iot = await fetch('/api/telemetry').then(r => r.ok ? r.json() : null).catch(() => null);
        if (iot && typeof iot.indoorTemp === 'number') {
          const simAvg = results?.summary?.avgIndoor ?? iot.indoorTemp;
          const deltaNum = Math.abs(iot.indoorTemp - simAvg);
          const calState = deltaNum <= 2.5 ? 'Calibrated' : 'Leak/Drift Alert';
          iotResidualHtml = `${iot.deviceId}: ${iot.indoorTemp}°C (Δ ${deltaNum.toFixed(1)}°C · ${calState})`;
        }
      } catch (e) { /* ignore */ }
    }

    const stormPass = (results?.summary?.isHotClimate || results?.summary?.isRainyClimate)
      ? (results.summary.peakIndoorWBGT < 27.5)
      : (drdo.minIndoor72h >= 5.0);
    const ready = stormPass && drdo.co2Safe && struct.snowSheddingOk && !struct.wallCondensationRisk;
    if (badge) {
      badge.className = `status-badge ${ready ? 'status-complete' : 'status-ready'}`;
      badge.textContent = ready ? 'DRDO FIELD READY' : 'OPTIMIZATION ADVISED';
    }

    const card = (title, val, sub, color) => `
      <div class="drdo-mini-card">
        <div class="drdo-mini-title">${title}</div>
        <div class="drdo-mini-val" style="color: ${color};">${val}</div>
        <div class="drdo-mini-sub">${sub}</div>
      </div>`;

    if (results?.summary?.isHotClimate || results?.summary?.isRainyClimate) {
      const s = results.summary;
      const wbgtSafe = s.peakIndoorWBGT < 27.5;
      const isRainy = !!s.isRainyClimate;
      grid.innerHTML = [
        card(isRainy ? 'Monsoon Indoor WBGT' : 'DIPAS WBGT Stress', `${s.peakIndoorWBGT}°C`, `${s.wbgtRiskLevel} (Out: ${s.outdoorWBGT}°C)`, wbgtSafe ? '#10b981' : '#f43f5e'),
        card(isRainy ? 'Monsoon Roof & Runoff' : 'Heat Relief ΔT', isRainy ? `Pitch ${d.roofPitch}°` : `-${s.heatReliefDeltaC}°C`, isRainy ? `${struct.snowSheddingOk ? 'Rapid Runoff OK' : 'Raise Pitch ≥ 25°'} · Squall ${struct.windPressureKpa} kPa` : `Peak ${s.maxIndoor}°C vs Out ${s.ambientMax}°C`, isRainy ? (struct.snowSheddingOk ? '#10b981' : '#f59e0b') : (s.heatReliefDeltaC >= 6 ? '#10b981' : '#f59e0b')),
        card('Indoor CO₂ & Dew Pt', `${drdo.co2SteadyPpm} ppm`, `${drdo.co2Safe ? 'Within < 1,000 ppm' : 'Raise ACH / ERV'} · Dew ${struct.dewPointC}°C`, drdo.co2Safe ? '#10b981' : '#f43f5e'),
        card('Envelope & 7-Day Peak', `${Math.round((eng.materials?.roof?.solarReflectance ?? 0.45)*100)}% SRI`, `Heat Index ${s.peakHeatIndexC}°C${seq7d ? ` · 7d Peak ${seq7d.maxIndoor7d}°C` : ''}`, '#38bdf8'),
        card('Wind Uplift & Packability', `${struct.windPressureKpa} kPa`, `${drdo.modularity.maxModuleKg} kg/panel (${drdo.modularity.packability})`, '#38bdf8'),
        card('Microgrid & Airlift', `${drdo.microgrid.requiredPvKw}kWp / ${drdo.microgrid.requiredBatteryKWh}kWh`, `${drdo.mi17Sorties} Sortie(s) (${(drdo.totalMassKg/1000).toFixed(1)}t) · ${iotResidualHtml}`, '#38bdf8')
      ].join('');
      return;
    }

    grid.innerHTML = [
      card('72h / 7d Storm Autonomy', `${drdo.minIndoor72h}°C / ${seq7d ? seq7d.minIndoor7d : drdo.minIndoor72h}°C`, `72h Aux: ${drdo.totalAux72hKWh} kWh · ${drdo.hoursAboveSurvival5C}/72h ≥ 5°C`, stormPass ? '#10b981' : '#f59e0b'),
      card('CO₂ & Altitude Hypoxia', `${drdo.co2SteadyPpm} ppm · ${drdo.pO2Kpa} kPa`, `${drdo.hypoxiaRisk}${drdo.recommendedO2FlowLpm > 0 ? ` (${drdo.recommendedO2FlowLpm} L/m O₂)` : ''}`, (drdo.co2Safe && drdo.pO2Kpa >= 12.0) ? '#10b981' : '#f59e0b'),
      card('Wall / Aperture IR Stealth', `+${drdo.maxSkinIrDeltaC}°C / +${drdo.peakApertureIrDeltaC}°C`, `${drdo.irStealthRating} (Glass +${drdo.maxGlassIrDeltaC}°C)`, drdo.irStealthRating === 'LOW SIGNATURE' ? '#10b981' : '#f59e0b'),
      card('IS 875 & Dynamic Dew Pt', `${struct.roofSnowLoadKpa} / ${struct.windPressureKpa} kPa`, `Wall ${struct.tSurfWallMin}°C vs Dew ${struct.dewPointC}°C${struct.permafrostRisk ? ' · Permafrost Risk' : ''}`, (!struct.wallCondensationRisk && struct.snowSheddingOk && !struct.permafrostRisk) ? '#38bdf8' : '#f43f5e'),
      card('PV + LiFePO₄ Microgrid', `${drdo.microgrid.requiredPvKw} kWp · ${drdo.microgrid.requiredBatteryKWh} kWh`, `+${drdo.microgrid.microgridMassKg} kg · Saves ${drdo.microgrid.fuelSortiesPerWinter} fuel sortie(s)/yr`, '#10b981'),
      card('Airlift & Modularity', `${drdo.mi17Sorties} Sortie(s) (${(drdo.totalMassKg/1000).toFixed(1)}t)`, `${drdo.modularity.maxModuleKg} kg/panel (${drdo.modularity.packability}) · ${iotResidualHtml}`, '#38bdf8')
    ].join('');
  }

  renderTemperatureChart(ts) {
    const ctx = document.getElementById('chartTempProfile');
    if (!ctx) return;

    if (this.tempChart) {
      this.tempChart.destroy();
    }

    this.tempChart = new Chart(ctx, {
      type: 'line',
      data: {
        labels: ts.hours,
        datasets: [
          {
            label: 'Indoor Shelter Temp (°C)',
            data: ts.tIndoor,
            borderColor: '#f59e0b',
            backgroundColor: 'rgba(245, 158, 11, 0.15)',
            borderWidth: 3,
            fill: true,
            tension: 0.35,
            pointRadius: 2
          },
          {
            label: 'Ambient Ladakh Temp (°C)',
            data: ts.tAmbient,
            borderColor: '#38bdf8',
            borderDash: [5, 5],
            borderWidth: 2,
            tension: 0.3,
            pointRadius: 0
          },
          {
            label: 'Thermal Storage Temp (°C)',
            data: ts.tStorage,
            borderColor: '#10b981',
            borderWidth: 2,
            tension: 0.3,
            pointRadius: 0
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: {
            labels: { color: (window.getChartTheme ? window.getChartTheme().text : '#cbd5e1'), font: { family: 'Inter', size: 12 } }
          },
          tooltip: {
            mode: 'index',
            intersect: false
          }
        },
        scales: {
          x: {
            grid: { color: (window.getChartTheme ? window.getChartTheme().grid : '#1e293b') },
            ticks: { color: (window.getChartTheme ? window.getChartTheme().muted : '#94a3b8') }
          },
          y: {
            grid: { color: (window.getChartTheme ? window.getChartTheme().grid : '#1e293b') },
            ticks: {
              color: (window.getChartTheme ? window.getChartTheme().muted : '#94a3b8'),
              callback: val => `${val}°C`
            },
            title: {
              display: true,
              text: 'Temperature (°C)',
              color: (window.getChartTheme ? window.getChartTheme().muted : '#94a3b8')
            }
          }
        }
      }
    });
  }

  renderEnergyFluxChart(ts) {
    const ctx = document.getElementById('chartEnergyFlux');
    if (!ctx) return;

    if (this.energyChart) {
      this.energyChart.destroy();
    }

    this.energyChart = new Chart(ctx, {
      type: 'bar',
      data: {
        labels: ts.hours,
        datasets: [
          {
            label: 'Solar Heat Captured (W)',
            data: ts.qSolarGain,
            backgroundColor: '#f59e0b',
            borderRadius: 4
          },
          {
            label: 'Envelope Conductive Loss (W)',
            data: ts.qEnvelopeLoss,
            backgroundColor: 'rgba(239, 68, 68, 0.75)',
            borderRadius: 4
          },
          {
            label: 'Infiltration Loss (W)',
            data: ts.qInfiltrationLoss,
            backgroundColor: 'rgba(56, 189, 248, 0.65)',
            borderRadius: 4
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: {
            labels: { color: (window.getChartTheme ? window.getChartTheme().text : '#cbd5e1'), font: { family: 'Inter', size: 12 } }
          }
        },
        scales: {
          x: {
            stacked: false,
            grid: { color: (window.getChartTheme ? window.getChartTheme().grid : '#1e293b') },
            ticks: { color: (window.getChartTheme ? window.getChartTheme().muted : '#94a3b8') }
          },
          y: {
            grid: { color: (window.getChartTheme ? window.getChartTheme().grid : '#1e293b') },
            ticks: { color: (window.getChartTheme ? window.getChartTheme().muted : '#94a3b8'), callback: val => `${val} W` },
            title: { display: true, text: 'Instantaneous Thermal Rate (Watts)', color: (window.getChartTheme ? window.getChartTheme().muted : '#94a3b8') }
          }
        }
      }
    });
  }

  renderStorageChart(ts) {
    const ctx = document.getElementById('chartStorageState');
    if (!ctx) return;

    if (this.storageChart) {
      this.storageChart.destroy();
    }

    this.storageChart = new Chart(ctx, {
      type: 'line',
      data: {
        labels: ts.hours,
        datasets: [
          {
            label: 'Heat Flux To/From Storage (W)',
            data: ts.qStorageHeatFlow,
            borderColor: '#10b981',
            backgroundColor: 'rgba(16, 185, 129, 0.1)',
            fill: true,
            tension: 0.35
          },
          {
            label: 'Auxiliary Heating Demand (W)',
            data: ts.qAuxiliaryHeating,
            borderColor: '#ef4444',
            backgroundColor: 'rgba(239, 68, 68, 0.15)',
            fill: true,
            tension: 0.2
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { labels: { color: (window.getChartTheme ? window.getChartTheme().text : '#cbd5e1'), font: { family: 'Inter', size: 12 } } }
        },
        scales: {
          x: { grid: { color: (window.getChartTheme ? window.getChartTheme().grid : '#1e293b') }, ticks: { color: (window.getChartTheme ? window.getChartTheme().muted : '#94a3b8') } },
          y: { grid: { color: (window.getChartTheme ? window.getChartTheme().grid : '#1e293b') }, ticks: { color: (window.getChartTheme ? window.getChartTheme().muted : '#94a3b8') } }
        }
      }
    });
  }

  render7DayExtremeChart() {
    if (!window.thermalEngine || typeof window.thermalEngine.run7DayExtremeSequence !== 'function') return;
    const seq = window.thermalEngine.run7DayExtremeSequence(window.state.shelterDesign, window.state.climateProfile);
    if (!seq || !seq.daily) return;

    const badge = document.getElementById('extreme7dBadge');
    if (badge) {
      badge.textContent = seq.isHot ? `PEAK ${seq.maxIndoor7d}°C` : `MIN ${seq.minIndoor7d}°C`;
      badge.className = `status-badge ${seq.isHot ? (seq.maxIndoor7d <= 28 ? 'status-complete' : 'status-ready') : (seq.minIndoor7d >= 0 ? 'status-complete' : 'status-ready')}`;
    }

    const statsEl = document.getElementById('extreme7dStats');
    if (statsEl) {
      statsEl.innerHTML = `
        <span>7-Day Min / Max: <strong style="color:#38bdf8;">${seq.minIndoor7d}°C / ${seq.maxIndoor7d}°C</strong></span>
        <span>7-Day Total Aux: <strong style="color:#f59e0b;">${seq.totalAux7dKWh} kWh</strong></span>
        <span>Altitude-Derated Fuel Reserve: <strong style="color:#10b981;">${seq.fuel7dLiters} L</strong></span>
      `;
    }

    const ctx = document.getElementById('chartExtreme7Day');
    if (!ctx || !window.Chart) return;
    if (this.extreme7dChart) this.extreme7dChart.destroy();

    const ct = window.getChartTheme ? window.getChartTheme() : { text: '#cbd5e1', muted: '#94a3b8', grid: '#1e293b' };
    this.extreme7dChart = new Chart(ctx, {
      type: 'bar',
      data: {
        labels: seq.daily.map(d => d.label),
        datasets: [
          {
            type: 'line',
            label: 'Min Indoor Temp (°C)',
            data: seq.daily.map(d => d.minIndoor),
            borderColor: '#38bdf8',
            backgroundColor: 'rgba(56, 189, 248, 0.15)',
            borderWidth: 2.5,
            yAxisID: 'yTemp',
            tension: 0.3
          },
          {
            type: 'line',
            label: 'Max Indoor Temp (°C)',
            data: seq.daily.map(d => d.maxIndoor),
            borderColor: '#f59e0b',
            borderWidth: 2,
            borderDash: [4, 4],
            yAxisID: 'yTemp',
            tension: 0.3
          },
          {
            type: 'bar',
            label: 'Daily Aux Energy (kWh)',
            data: seq.daily.map(d => d.auxKWh),
            backgroundColor: 'rgba(239, 68, 68, 0.65)',
            borderRadius: 4,
            yAxisID: 'yKwh'
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { labels: { color: ct.text, font: { size: 11 } } } },
        scales: {
          x: { grid: { color: ct.grid }, ticks: { color: ct.muted } },
          yTemp: { position: 'left', grid: { color: ct.grid }, ticks: { color: '#38bdf8', callback: v => `${v}°C` } },
          yKwh: { position: 'right', grid: { drawOnChartArea: false }, ticks: { color: '#f87171', callback: v => `${v} kWh` } }
        }
      }
    });
  }
}

// Global initialization
window.SimulationUI = SimulationUI;
