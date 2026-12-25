/**
 * SOLARTHERM v2.0 - Multi-Objective Optimization Engine
 * Evaluates parametric design candidates to minimize auxiliary heating/cooling,
 * prevent daytime overheating, and keep BoQ deadweight and airlift sorties feasible.
 */

class OptimizerUI {
  constructor() {
    this.candidates = [];
    this.lastOptimizationSummary = null;
    window.optimizerUI = this;
    this.initEventListeners();
  }

  initEventListeners() {
    const runBtn = document.getElementById('btnRunOptimization');
    if (runBtn) {
      runBtn.addEventListener('click', () => this.runOptimizationSearch());
    }

    const applyBtn = document.getElementById('btnApplyBestDesign');
    if (applyBtn) {
      applyBtn.addEventListener('click', () => this.applyBestDesign());
    }

    if (window.state) {
      window.state.subscribe((st, key) => {
        if (key === 'climateProfile' || key === 'shelterDesign') {
          this.candidates = [];
          if (st.activeTab === 'optimization' && key === 'climateProfile') {
            this.runOptimizationSearch();
          }
        } else if (key === 'activeTab' && st.activeTab === 'optimization' && this.candidates.length === 0) {
          this.runOptimizationSearch();
        }
      });
    }
  }

  _buildWeatherAlignedClimate() {
    const clim = JSON.parse(JSON.stringify(window.state.climateProfile));
    const fc = window.weatherForecast && window.weatherForecast.currentData ? window.weatherForecast.currentData : null;
    if (fc && fc.temperature && fc.temperature.length >= 24 && Math.abs((fc.lat || 0) - (clim.lat || 0)) < 0.2 && Math.abs((fc.lon || 0) - (clim.lon || 0)) < 0.2) {
      clim.hourlyAmbient = fc.temperature.slice(0, 24);
      if (fc.windSpeed && fc.windSpeed.length >= 24) clim.hourlyWindMps = fc.windSpeed.slice(0, 24);
      if (fc.solarRadiation && fc.solarRadiation.length >= 24 && fc.solarRadiation.some(v => v > 0)) {
        clim.hourlySolarGHI = fc.solarRadiation.slice(0, 24);
      }
      const isHot = clim.climateMode === 'hot-humid' || clim.climateMode === 'hot-arid' || Math.max(...clim.hourlyAmbient) >= 28;
      clim.designWinterTemp = isHot ? Math.max(...clim.hourlyAmbient) : Math.min(...clim.hourlyAmbient);
      clim.windSpeed = parseFloat((clim.hourlyWindMps.reduce((a, b) => a + b, 0) / 24).toFixed(1));
      clim.weatherSourceLabel = fc.sourceName || '24h Forecast';
    } else {
      clim.weatherSourceLabel = clim.dataSource || 'NASA POWER Baseline';
    }
    return clim;
  }

  runOptimizationSearch() {
    const runBtn = document.getElementById('btnRunOptimization');
    if (runBtn) {
      runBtn.innerHTML = '<span class="spinner"></span> Optimizing for 24h Location Weather...';
      runBtn.disabled = true;
    }

    setTimeout(() => {
      const baseline = JSON.parse(JSON.stringify(window.state.shelterDesign));
      const clim = this._buildWeatherAlignedClimate();

      // Compute site-aware uninsulated reference shelter aux demand once for speed & consistency
      const refDesign = {
        ...baseline,
        wallMaterial: 'plain_concrete',
        wallThickness: 0.20,
        roofMaterial: 'metal_corrugated',
        roofThickness: 0.15,
        floorMaterial: 'concrete_slab_ground',
        floorThickness: 0.10,
        windowType: 'double_pane',
        thermalStorageType: 'none',
        thermalStorageMass: 0,
        coolingSystem: 'none'
      };
      const refSim = window.thermalEngine.run24HourTransient(refDesign, clim, { _isReference: true });
      const referenceAuxKWh = Math.max(1, refSim.summary.totalAuxHeatingKWh);

      const resBase = window.thermalEngine.run24HourTransient(baseline, clim, { referenceAuxKWh });
      const engBase = window.state.getComputedEngineering(baseline, clim);
      const baseMass = Math.round(engBase.masses.totalMass);
      const payloadKg = engBase.mi17PayloadKg || 3000;
      const baseValidity = window.thermalEngine.evaluateLocationBuildValidity
        ? window.thermalEngine.evaluateLocationBuildValidity(baseline, clim)
        : null;

      const isHot = resBase.summary.isHotClimate;
      const climateMode = resBase.summary.climateMode;

      const pool = [];
      let idx = 1;

      if (isHot) {
        const wallChoices = [
          { wallMaterial: 'puf_composite', wallThickness: 0.15 },
          { wallMaterial: 'aac_block', wallThickness: 0.20 }
        ];
        const roofChoices = [
          { roofMaterial: 'cool_roof_puf', roofThickness: 0.16 },
          { roofMaterial: 'double_skin_shaded_roof', roofThickness: 0.18 }
        ];
        const glassChoices = ['solar_control_shaded', 'double_low_e'];
        const storageChoices = [
          { thermalStorageType: 'bio_pcm_25_cooling', thermalStorageMass: 500 },
          { thermalStorageType: 'water_thermal_mass', thermalStorageMass: 600 }
        ];
        const coolingChoices = climateMode === 'hot-arid'
          ? ['evaporative_cooler', 'solar_dehumid_ac', 'night_flush_erv']
          : ['solar_dehumid_ac', 'night_flush_erv'];

        for (const w of wallChoices) {
          for (const rf of roofChoices) {
            for (const g of glassChoices) {
              for (const st of storageChoices) {
                for (const cs of coolingChoices) {
                  const cfg = JSON.parse(JSON.stringify(baseline));
                  cfg.id = `SHELTER-HOT-${idx++}`;
                  cfg.wallMaterial = w.wallMaterial;
                  cfg.wallThickness = w.wallThickness;
                  cfg.roofMaterial = rf.roofMaterial;
                  cfg.roofThickness = rf.roofThickness;
                  cfg.floorMaterial = 'insulated_aerogel_floor';
                  cfg.floorThickness = 0.10;
                  cfg.windowType = g;
                  cfg.windowArea = 2.5;
                  cfg.roofPitch = 20;
                  cfg.thermalStorageType = st.thermalStorageType;
                  cfg.thermalStorageMass = st.thermalStorageMass;
                  cfg.coolingSystem = cs;

                  const eng = window.state.getComputedEngineering(cfg, clim);
                  const res = window.thermalEngine.run24HourTransient(cfg, clim, { referenceAuxKWh });
                  const totalMass = Math.round(eng.masses.totalMass);
                  const sorties = Math.max(1, Math.ceil(totalMass / payloadKg));
                  // Minimize WBGT heat stress + peak indoor temp + cooling kWh + deadweight, reward comfort hours
                  const score =
                    (res.summary.peakIndoorWBGT * 3.0) +
                    res.summary.maxIndoor +
                    (res.summary.totalAuxHeatingKWh * 0.5) +
                    (totalMass / 2500) -
                    (res.summary.comfortHours * 0.3);
                  pool.push({ config: cfg, res, eng, totalMass, sorties, score });
                }
              }
            }
          }
        }
      } else {
        // Multi-objective parametric search across cold high-altitude space
        const wallChoices = [
          { wallMaterial: 'puf_composite', wallThickness: 0.16 },
          { wallMaterial: 'puf_composite', wallThickness: 0.22 },
          { wallMaterial: 'puf_composite', wallThickness: 0.28 },
          { wallMaterial: 'sip_timber', wallThickness: 0.20 },
          { wallMaterial: 'stone_masonry_xps', wallThickness: 0.30 }
        ];
        const roofChoices = [
          { roofMaterial: 'metal_corrugated', roofThickness: 0.20 },
          { roofMaterial: 'metal_corrugated', roofThickness: 0.28 }
        ];
        const glassChoices = ['double_low_e', 'triple_low_e', 'vacuum_insulated'];
        const storageChoices = [
          { thermalStorageType: 'water_thermal_mass', thermalStorageMass: 600 },
          { thermalStorageType: 'water_thermal_mass', thermalStorageMass: 900 },
          { thermalStorageType: 'bio_pcm_21', thermalStorageMass: 500 },
          { thermalStorageType: 'bio_pcm_21', thermalStorageMass: 800 },
          { thermalStorageType: 'inorganic_salt_23', thermalStorageMass: 600 }
        ];
        const windowAreas = [2.0, 2.5, 3.5, 4.5];
        const ventPackages = [
          { ach: 0.80, erv: false, shutter: false },
          { ach: 0.80, erv: true, shutter: true }
        ];

        for (const w of wallChoices) {
          for (const rf of roofChoices) {
            for (const g of glassChoices) {
              for (const st of storageChoices) {
                for (const wa of windowAreas) {
                  for (const vp of ventPackages) {
                    const cfg = JSON.parse(JSON.stringify(baseline));
                    cfg.id = `SHELTER-OPT-${idx++}`;
                    cfg.wallMaterial = w.wallMaterial;
                    cfg.wallThickness = w.wallThickness;
                    cfg.roofMaterial = rf.roofMaterial;
                    cfg.roofThickness = rf.roofThickness;
                    cfg.floorMaterial = 'insulated_aerogel_floor';
                    cfg.floorThickness = 0.10;
                    cfg.windowType = g;
                    cfg.windowArea = wa;
                    cfg.roofPitch = clim.elevation > 4000 ? 30 : 25;
                    cfg.thermalStorageType = st.thermalStorageType;
                    cfg.thermalStorageMass = st.thermalStorageMass;
                    cfg.airChangesPerHour = vp.ach;
                    cfg.ervEnabled = vp.erv;
                    cfg.ervEfficiency = 0.80;
                    cfg.nightShutter = vp.shutter;
                    cfg.coolingSystem = 'none';

                    const eng = window.state.getComputedEngineering(cfg, clim);
                    const res = window.thermalEngine.run24HourTransient(cfg, clim, { referenceAuxKWh });
                    const totalMass = Math.round(eng.masses.totalMass);
                    const sorties = Math.max(1, Math.ceil(totalMass / payloadKg));

                    // Penalize daytime overheating (>28°C), sub-zero/survival drops, deadweight, and extra sorties
                    const overheatPenalty = Math.max(0, res.summary.maxIndoor - 28.0) * 1.5;
                    const survivalPenalty = Math.max(0, -4.5 - res.summary.minIndoor) * 4.5;
                    const freezePenalty = Math.max(0, 5.0 - res.summary.minIndoor) * 0.8;
                    const score =
                      res.summary.totalAuxHeatingKWh +
                      overheatPenalty +
                      survivalPenalty +
                      freezePenalty +
                      (totalMass / 1500) +
                      (sorties * 2.5) -
                      (res.summary.comfortHours * 0.5);
                    pool.push({ config: cfg, res, eng, totalMass, sorties, score });
                  }
                }
              }
            }
          }
        }
      }

      pool.sort((a, b) => a.score - b.score);

      // Rank 1: Overall Optimal
      const bestOverall = pool[0];

      // Rank 2: Best Lightweight Airlift Twin (strictly fewest sorties, then lightest deadweight with strong score)
      const others = pool.filter(p => p.config.id !== bestOverall.config.id);
      const lighter = others.filter(p => p.totalMass < bestOverall.totalMass);
      const airliftCandidates = lighter.length > 0 ? lighter : others;
      airliftCandidates.sort((a, b) => {
        if (a.sorties !== b.sorties) return a.sorties - b.sorties;
        if (Math.abs(a.score - b.score) > 6.0) return a.score - b.score;
        return a.totalMass - b.totalMass;
      });
      const bestAirlift = airliftCandidates[0] || pool[1];

      const calcSavingsVsBase = (auxKWh) => {
        if (resBase.summary.totalAuxHeatingKWh <= 0) return 0;
        return Math.round(((resBase.summary.totalAuxHeatingKWh - auxKWh) / resBase.summary.totalAuxHeatingKWh) * 100);
      };

      this.candidates = [
        {
          name: `Option A: ${bestOverall.eng.materials.wall.name.split(' ')[0]} + ${bestOverall.eng.materials.storage.type} (Optimal)`,
          config: bestOverall.config,
          res: bestOverall.res,
          totalMass: bestOverall.totalMass,
          sorties: bestOverall.sorties,
          savingsVsBasePct: calcSavingsVsBase(bestOverall.res.summary.totalAuxHeatingKWh),
          rank: 1,
          badge: `Rank 1 · ${bestOverall.sorties} Mi-17 Sortie(s) · ${(bestOverall.totalMass / 1000).toFixed(1)}t`
        },
        {
          name: `Option B: ${bestAirlift.eng.materials.wall.name.split(' ')[0]} Airlift Twin`,
          config: bestAirlift.config,
          res: bestAirlift.res,
          totalMass: bestAirlift.totalMass,
          sorties: bestAirlift.sorties,
          savingsVsBasePct: calcSavingsVsBase(bestAirlift.res.summary.totalAuxHeatingKWh),
          rank: 2,
          badge: `Rank 2 · ${bestAirlift.sorties} Mi-17 Sortie(s) · ${(bestAirlift.totalMass / 1000).toFixed(1)}t`
        },
        {
          name: 'Baseline (Current)',
          config: baseline,
          res: resBase,
          totalMass: baseMass,
          sorties: Math.max(1, Math.ceil(baseMass / payloadKg)),
          savingsVsBasePct: 0,
          rank: 3,
          badge: `Current · ${Math.max(1, Math.ceil(baseMass / payloadKg))} Sortie(s) · ${(baseMass / 1000).toFixed(1)}t`
        }
      ];

      this.candidates.sort((a, b) => a.rank - b.rank);

      const bestValidity = window.thermalEngine.evaluateLocationBuildValidity
        ? window.thermalEngine.evaluateLocationBuildValidity(bestOverall.config, clim)
        : null;

      this.lastOptimizationSummary = {
        weatherSource: clim.weatherSourceLabel,
        siteName: clim.name,
        elevation: clim.elevation,
        baseValidity,
        bestValidity,
        bestConfig: bestOverall.config,
        baseMetrics: {
          minIndoor: resBase.summary.minIndoor,
          maxIndoor: resBase.summary.maxIndoor,
          peakIndoorWBGT: resBase.summary.peakIndoorWBGT,
          auxKWh: resBase.summary.totalAuxHeatingKWh
        },
        bestMetrics: {
          isHotClimate: bestOverall.res.summary.isHotClimate,
          minIndoor: bestOverall.res.summary.minIndoor,
          maxIndoor: bestOverall.res.summary.maxIndoor,
          peakIndoorWBGT: bestOverall.res.summary.peakIndoorWBGT,
          auxKWh: bestOverall.res.summary.totalAuxHeatingKWh,
          coolingSystem: bestOverall.config.coolingSystem,
          massKg: bestOverall.totalMass,
          sorties: bestOverall.sorties
        }
      };

      this.renderBuildValidityCard(clim, baseValidity, bestValidity, bestOverall);
      this.renderCandidates();

      if (runBtn) {
        runBtn.innerHTML = '⚡ Re-run Optimization Search';
        runBtn.disabled = false;
      }
    }, 500);
  }

  renderCandidates() {
    const container = document.getElementById('optimizationCandidateGrid');
    if (!container) return;

    const fmtTemp = (t) => `${t > 0 ? '+' : ''}${t}°C`;

    container.innerHTML = this.candidates.map((c) => {
      const s = c.res.summary;
      const achVal = c.config.airChangesPerHour != null ? c.config.airChangesPerHour : (s.isHotClimate ? 1.0 : 0.8);
      const savingsTxt = c.rank === 3
        ? `${s.energySavingsPct}% vs Ref`
        : `${c.savingsVsBasePct >= 0 ? c.savingsVsBasePct : 0}% vs Current (${s.energySavingsPct}% vs Ref)`;

      return `
      <div class="optimization-card ${c.rank === 1 ? 'card-optimal' : ''}">
        <div class="opt-header">
          <div>
            <div class="opt-title">${c.name}</div>
            <div class="opt-badge ${c.rank === 1 ? 'badge-winner' : ''}">${c.badge}</div>
          </div>
          ${c.rank === 1 ? '<div class="winner-crown">★ RANK 1</div>' : ''}
        </div>

        <div class="opt-specs">
          <div class="spec-item">Wall: <strong>${window.MATERIALS_DB.wall[c.config.wallMaterial].name} (${(c.config.wallThickness * 1000).toFixed(0)}mm)</strong></div>
          <div class="spec-item">Roof: <strong>${window.MATERIALS_DB.roof[c.config.roofMaterial].name} (${(c.config.roofThickness * 1000).toFixed(0)}mm)</strong></div>
          <div class="spec-item">Glazing &amp; Vent: <strong>${window.MATERIALS_DB.glazing[c.config.windowType].name} (${c.config.windowArea}m² · ${achVal} ACH${c.config.ervEnabled ? ' · 80% ERV' : ''}${c.config.nightShutter ? ' · Night Shutter' : ''})</strong></div>
          <div class="spec-item">Storage / Cooling: <strong>${window.MATERIALS_DB.thermalStorage[c.config.thermalStorageType].name} (${c.config.thermalStorageMass} kg)${c.config.coolingSystem && c.config.coolingSystem !== 'none' ? ' · ' + c.config.coolingSystem.replace(/_/g, ' ') : ''}</strong></div>
        </div>

        <div class="opt-metrics-grid">
          <div class="opt-metric">
            <span class="lbl">${s.isHotClimate ? 'Peak Indoor / WBGT' : 'Min / Peak Indoor'}</span>
            <span class="val ${s.isHotClimate ? (s.peakIndoorWBGT < 27.5 ? 'green' : 'red') : (s.minIndoor >= 5 && s.maxIndoor <= 30 ? 'green' : s.minIndoor < 0 ? 'red' : '')}">
              ${s.isHotClimate ? `${s.maxIndoor}°C / ${s.peakIndoorWBGT}°C` : `${fmtTemp(s.minIndoor)} / ${fmtTemp(s.maxIndoor)}`}
            </span>
          </div>
          <div class="opt-metric">
            <span class="lbl">${s.isHotClimate ? 'Cooling Load' : 'Aux Heating Needed'}</span>
            <span class="val">${s.totalAuxHeatingKWh} kWh/day</span>
          </div>
          <div class="opt-metric">
            <span class="lbl">Fuel Savings</span>
            <span class="val highlight">${savingsTxt}</span>
          </div>
          <div class="opt-metric">
            <span class="lbl">Comfort Hours (15–27.5°C)</span>
            <span class="val">${s.comfortHours} / 24 hrs</span>
          </div>
        </div>

        ${c.rank === 1 ? `
          <button id="btnApplyBestDesignCard" class="btn-apply-best">
            ✓ Apply Best Design to 3D Digital Twin
          </button>
        ` : ''}
      </div>
    `;
    }).join('');

    const applyCardBtn = document.getElementById('btnApplyBestDesignCard');
    if (applyCardBtn) {
      applyCardBtn.addEventListener('click', () => this.applyBestDesign());
    }
  }

  renderBuildValidityCard(clim, baseVal, bestVal, bestOverall) {
    const card = document.getElementById('siteBuildValidityCard');
    if (!card || !baseVal || !bestVal) return;

    const colorFor = (lvl) => lvl === 'pass' ? '#10b981' : lvl === 'warn' ? '#f59e0b' : '#f43f5e';
    const baseCol = colorFor(baseVal.verdictLevel);
    const bestCol = colorFor(bestVal.verdictLevel);

    card.innerHTML = `
      <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; margin-bottom:10px;">
        <div>
          <div style="font-size:13px; font-weight:700; color:var(--text-primary);">📍 Location Build Validity &amp; 24-Hour Weather Survival — ${clim.name} (${clim.elevation.toLocaleString()}m)</div>
          <div style="font-size:11px; color:var(--text-secondary);">24h Weather Basis: ${clim.weatherSourceLabel} · ${bestOverall.res.summary.isHotClimate ? 'Peak' : 'Min'} ${clim.designWinterTemp}°C · Wind ${clim.windSpeed} m/s · Zone: ${bestVal.elevationZone}</div>
        </div>
        <span style="padding:4px 10px; border-radius:4px; font-size:11px; font-weight:700; background:var(--bg-secondary); border:1px solid ${bestCol}; color:${bestCol};">
          OPTIMIZED: ${bestVal.verdict}
        </span>
      </div>
      <div class="validity-split-grid">
        <div class="validity-panel-box" style="border-color:${baseCol}55;">
          <div style="font-size:11px; font-weight:700; color:${baseCol}; margin-bottom:4px;">CURRENT DESIGN: ${baseVal.verdict}</div>
          <div style="font-size:11.5px; color:var(--text-primary); margin-bottom:6px;">
            Valid Site? <strong>${baseVal.siteValidToBuild ? 'YES' : 'NO'}</strong> · Will Shelter Stay/Survive? <strong>${baseVal.willStayAtLocation ? 'YES' : 'NO'}</strong> · Min/Peak: <strong>${baseVal.minIndoor24h}°C / ${baseVal.maxIndoor24h}°C</strong>
          </div>
          <ul style="margin:0; padding-left:16px; font-size:11px; color:var(--text-secondary); line-height:1.45;">
            ${baseVal.reasons.slice(0, 3).map(r => `<li>${r}</li>`).join('')}
          </ul>
        </div>
        <div class="validity-panel-box" style="border-color:${bestCol}77;">
          <div style="font-size:11px; font-weight:700; color:${bestCol}; margin-bottom:4px;">AFTER 24H OPTIMIZATION: ${bestVal.verdict}</div>
          <div style="font-size:11.5px; color:var(--text-primary); margin-bottom:6px;">
            Valid Site? <strong>${bestVal.siteValidToBuild ? 'YES' : 'NO'}</strong> · Will Shelter Stay/Survive? <strong>${bestVal.willStayAtLocation ? 'YES' : 'NO'}</strong>${bestVal.anchoringRequired ? ` (with ${bestVal.anchorCount} anchors)` : ''} · Min/Peak: <strong>${bestVal.minIndoor24h}°C / ${bestVal.maxIndoor24h}°C</strong>
          </div>
          <ul style="margin:0; padding-left:16px; font-size:11px; color:var(--text-secondary); line-height:1.45;">
            ${bestVal.actions.length ? bestVal.actions.slice(0, 3).map(a => `<li>${a}</li>`).join('') : bestVal.reasons.map(r => `<li>${r}</li>`).join('')}
          </ul>
        </div>
      </div>
    `;
  }

  applyBestDesign() {
    const winner = this.candidates.find(c => c.rank === 1);
    if (!winner) return;

    const oldConfig = JSON.parse(JSON.stringify(window.state.shelterDesign));
    const baseMetrics = (this.lastOptimizationSummary && this.lastOptimizationSummary.baseMetrics)
      ? this.lastOptimizationSummary.baseMetrics
      : window.thermalEngine.run24HourTransient(oldConfig, this._buildWeatherAlignedClimate()).summary;

    window.state.shelterDesign = JSON.parse(JSON.stringify(winner.config));
    window.state.notify('shelterDesign');

    const fmtT = (v) => `${v > 0 ? '+' : ''}${v}°C`;
    const isHot = winner.res.summary.isHotClimate;
    const tempLine = isHot
      ? `Peak / WBGT: <strong>${baseMetrics.maxIndoor}°C / ${baseMetrics.peakIndoorWBGT}°C → ${winner.res.summary.maxIndoor}°C / ${winner.res.summary.peakIndoorWBGT}°C</strong>`
      : `Min / Peak Temp: <strong>${fmtT(baseMetrics.minIndoor)} / ${fmtT(baseMetrics.maxIndoor)} → ${fmtT(winner.res.summary.minIndoor)} / ${fmtT(winner.res.summary.maxIndoor)}</strong>`;

    // Notify user with change log
    const banner = document.getElementById('optimizationAppliedBanner');
    if (banner) {
      banner.innerHTML = `
        <div class="applied-alert">
          <div class="alert-title">✓ 3D Digital Twin Updated to Optimal Configuration</div>
          <div class="alert-changes">
            <span>• Wall Material: <strong>${window.MATERIALS_DB.wall[oldConfig.wallMaterial].name} → ${window.MATERIALS_DB.wall[winner.config.wallMaterial].name}</strong></span>
            <span>• Glazing: <strong>${window.MATERIALS_DB.glazing[oldConfig.windowType].name} → ${window.MATERIALS_DB.glazing[winner.config.windowType].name}</strong></span>
            <span>• Storage: <strong>${window.MATERIALS_DB.thermalStorage[oldConfig.thermalStorageType].name} → ${window.MATERIALS_DB.thermalStorage[winner.config.thermalStorageType].name}</strong></span>
            <span>• ${tempLine}</span>
          </div>
        </div>
      `;
      banner.style.display = 'block';
    }

    // Switch to Shelter Designer tab
    setTimeout(() => {
      const designerTabBtn = document.querySelector('[data-tab="designer"]');
      if (designerTabBtn) designerTabBtn.click();
    }, 1200);
  }
}

// Global initialization
window.OptimizerUI = OptimizerUI;
