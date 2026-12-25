/**
 * SOLARTHERM v2.0 - Design Sandbox / What-If Lab
 * Interactive sensitivity testing and marginal intervention deltas.
 */

class SandboxUI {
  constructor() {
    this.tornadoChart = null;
    this.activeInterventions = new Set();
    this.initEventListeners();
  }

  initEventListeners() {
    document.querySelectorAll('.sandbox-toggle').forEach(chk => {
      chk.addEventListener('change', () => {
        const item = chk.dataset.item;
        if (chk.checked) {
          this.activeInterventions.add(item);
        } else {
          this.activeInterventions.delete(item);
        }
        this.recalculateSandbox();
      });
    });

    const resetBtn = document.getElementById('btnResetSandbox');
    if (resetBtn) {
      resetBtn.addEventListener('click', () => {
        this.activeInterventions.clear();
        document.querySelectorAll('.sandbox-toggle').forEach(chk => chk.checked = false);
        this.recalculateSandbox();
      });
    }

    // Subscribe to activeTab
    window.state.subscribe((st, key) => {
      if (key === 'activeTab' && st.activeTab === 'sandbox') {
        this.recalculateSandbox();
        this.renderTornadoChart();
      }
    });
  }

  recalculateSandbox() {
    const baseline = JSON.parse(JSON.stringify(window.state.shelterDesign));
    const modified = JSON.parse(JSON.stringify(window.state.shelterDesign));

    // Apply active sandbox interventions
    if (this.activeInterventions.has('wall_insulation')) {
      modified.wallMaterial = 'puf_composite';
      modified.wallThickness = Math.max(0.18, modified.wallThickness + 0.05);
    }
    if (this.activeInterventions.has('triple_glazing')) {
      modified.windowType = 'triple_low_e';
    }
    if (this.activeInterventions.has('bio_pcm')) {
      modified.thermalStorageType = 'bio_pcm_21';
      modified.thermalStorageMass = Math.max(400, modified.thermalStorageMass);
    }
    if (this.activeInterventions.has('floor_insulation')) {
      modified.floorMaterial = 'insulated_aerogel_floor';
      modified.floorThickness = 0.14;
    }
    if (this.activeInterventions.has('airtight_sealing')) {
      modified.airChangesPerHour = 0.30;
    }
    if (this.activeInterventions.has('expand_south_glazing')) {
      modified.windowArea = Math.min(6.0, modified.windowArea + 1.5);
    }

    const resBase = window.thermalEngine.run24HourTransient(baseline, window.state.climateProfile);
    const resMod = window.thermalEngine.run24HourTransient(modified, window.state.climateProfile);

    const deltaTMin = (resMod.summary.minIndoor - resBase.summary.minIndoor).toFixed(1);
    const deltaLoss = (resMod.summary.totalEnvLossKWh - resBase.summary.totalEnvLossKWh).toFixed(1);
    const deltaAux = (resMod.summary.totalAuxHeatingKWh - resBase.summary.totalAuxHeatingKWh).toFixed(1);

    // Update delta displays
    const setDelta = (id, val, unit, isGoodWhenPositive) => {
      const el = document.getElementById(id);
      if (!el) return;
      const num = parseFloat(val);
      const sign = num > 0 ? '+' : '';
      el.textContent = `${sign}${val} ${unit}`;
      el.className = 'sandbox-metric-val ' + (
        num === 0 ? '' : (isGoodWhenPositive ? (num > 0 ? 'green' : 'red') : (num < 0 ? 'green' : 'red'))
      );
    };

    setDelta('sbDeltaTMin', deltaTMin, '°C', true);
    setDelta('sbDeltaLoss', deltaLoss, 'kWh/day', false);
    setDelta('sbDeltaAux', deltaAux, 'kWh/day', false);
    setDelta('sbModMinTemp', resMod.summary.minIndoor, '°C', true);

    const countEl = document.getElementById('sbActiveCount');
    if (countEl) countEl.textContent = `${this.activeInterventions.size} Active`;
  }

  renderTornadoChart() {
    const ctx = document.getElementById('chartTornadoSensitivity');
    if (!ctx) return;

    if (this.tornadoChart) {
      this.tornadoChart.destroy();
    }

    const baseline = JSON.parse(JSON.stringify(window.state.shelterDesign));
    const clim = window.state.climateProfile;
    const resBase = window.thermalEngine.run24HourTransient(baseline, clim);
    const baseMin = resBase.summary.minIndoor;

    const testDelta = (mutator) => {
      const mod = JSON.parse(JSON.stringify(baseline));
      mutator(mod);
      const res = window.thermalEngine.run24HourTransient(mod, clim);
      return parseFloat((res.summary.minIndoor - baseMin).toFixed(2));
    };

    const scenarios = [
      { label: 'Wall PUF Composite (+50mm)', delta: testDelta(m => { m.wallMaterial = 'puf_composite'; m.wallThickness = Math.max(0.18, m.wallThickness + 0.05); }) },
      { label: 'Triple Low-E Krypton Glazing', delta: testDelta(m => { m.windowType = 'triple_low_e'; }) },
      { label: 'Airtight Sealing (0.30 ACH)', delta: testDelta(m => { m.airChangesPerHour = 0.30; }) },
      { label: 'Bio-PCM 21°C Storage (500 kg)', delta: testDelta(m => { m.thermalStorageType = 'bio_pcm_21'; m.thermalStorageMass = Math.max(500, m.thermalStorageMass); }) },
      { label: 'Sub-Slab XPS Thermal Break', delta: testDelta(m => { m.floorMaterial = 'insulated_aerogel_floor'; m.floorThickness = 0.14; }) },
      { label: 'South Glazing (+1.5 m²)', delta: testDelta(m => { m.windowArea = Math.min(7.5, m.windowArea + 1.5); }) },
      { label: 'Roof PUF 220mm Upgrade', delta: testDelta(m => { m.roofMaterial = 'metal_corrugated'; m.roofThickness = 0.22; }) }
    ].sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));

    const variables = scenarios.map(s => s.label);
    const deltaMinTemps = scenarios.map(s => s.delta);

    this.tornadoChart = new Chart(ctx, {
      type: 'bar',
      data: {
        labels: variables,
        datasets: [
          {
            label: 'Improvement in Min Night Temp (+°C)',
            data: deltaMinTemps,
            backgroundColor: [
              '#38bdf8',
              '#0284c7',
              '#10b981',
              '#f59e0b',
              '#fbbf24',
              '#a855f7',
              '#64748b'
            ],
            borderRadius: 4
          }
        ]
      },
      options: {
        indexAxis: 'y',
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: false }
        },
        scales: {
          x: {
            grid: { color: (window.getChartTheme ? window.getChartTheme().grid : '#1e293b') },
            ticks: { color: (window.getChartTheme ? window.getChartTheme().muted : '#94a3b8'), callback: v => `+${v}°C` },
            title: { display: true, text: 'Marginal Thermal Lift in Minimum Indoor Temperature (°C)', color: (window.getChartTheme ? window.getChartTheme().muted : '#94a3b8') }
          },
          y: {
            grid: { display: false },
            ticks: { color: (window.getChartTheme ? window.getChartTheme().text : '#e2e8f0'), font: { family: 'Inter', size: 11 } }
          }
        }
      }
    });
  }
}

// Global initialization
window.SandboxUI = SandboxUI;
