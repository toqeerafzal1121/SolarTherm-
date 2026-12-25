const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.resolve(__dirname, '..');
const captured = {};
const makeEl = (id) => {
  if (!captured[id]) {
    captured[id] = {
      id, innerHTML: '', textContent: '', className: '', style: {}, value: '', options: [],
      classList: { add: () => {}, toggle: () => {}, contains: () => false },
      addEventListener: () => {},
      querySelectorAll: () => [],
      appendChild: () => {},
      getContext: () => null
    };
  }
  return captured[id];
};

const ctx = {
  console, Math, Date, Array, Object, Number, String, Boolean, JSON, Set,
  parseFloat, parseInt, isNaN,
  setTimeout: (fn) => { if (typeof fn === 'function') fn(); return 0; },
  clearTimeout: () => {},
  addEventListener: () => {},
  Chart: function (canvas, cfg) { this.cfg = cfg; this.destroy = () => {}; },
  document: {
    getElementById: (id) => makeEl(id),
    querySelectorAll: () => [],
    querySelector: () => null,
    createElement: () => makeEl('dyn')
  }
};
ctx.window = ctx;
vm.createContext(ctx);

for (const f of [
  'js/materials.js', 'js/state.js', 'js/solar-engine.js', 'js/thermal-model.js',
  'js/designer-ui.js', 'js/sandbox.js', 'js/simulation-ui.js', 'js/optimizer.js', 'js/validation.js',
  'js/ad-recommendations.js', 'js/report.js', 'js/ai-agent.js'
]) {
  vm.runInContext(fs.readFileSync(path.join(root, f), 'utf8'), ctx, { filename: f });
}

const clim = ctx.window.state.climateProfile;
const base = JSON.parse(JSON.stringify(ctx.window.state.shelterDesign));
const opt = JSON.parse(JSON.stringify(base));
opt.wallMaterial = 'puf_composite';
opt.wallThickness = 0.22;
opt.roofPitch = 28;
opt.floorMaterial = 'insulated_aerogel_floor';
opt.windowType = 'triple_low_e';
opt.thermalStorageType = 'bio_pcm_21';
opt.thermalStorageMass = 600;

// 1. Physics & SolarEngine orientation sensitivity
const resBase = ctx.window.thermalEngine.run24HourTransient(base, clim);
const resOpt = ctx.window.thermalEngine.run24HourTransient(opt, clim);
const northOpt = JSON.parse(JSON.stringify(opt));
northOpt.windowOrientation = 'north';
const resNorth = ctx.window.thermalEngine.run24HourTransient(northOpt, clim);

assert.strictEqual(resOpt.summary.solarGeometryActive, true, 'SolarEngine must be active');
assert(resOpt.summary.totalSolarKWh > resNorth.summary.totalSolarKWh * 3, 'South glazing must exceed North glazing by >3x in Ladakh winter');
assert(resOpt.summary.minIndoor > resBase.summary.minIndoor, 'Insulated PUF shelter must stay warmer than plain concrete');
assert(resOpt.summary.totalAuxHeatingKWh < resBase.summary.totalAuxHeatingKWh * 0.2, 'Insulated PUF aux energy must drop by >80%');

// 2. 1D Crank-Nicolson FDM Validation
const valUI = new ctx.window.ValidationUI();
const engOpt = ctx.window.state.getComputedEngineering(opt, clim);
const fdmOpt = valUI._runCrankNicolsonFDM(opt, clim, engOpt);
assert(fdmOpt.fourierPct < 0.05, `Fourier steady-state error too high: ${fdmOpt.fourierPct}%`);

// 3. DRDO 72h Blizzard Autonomy & IS 875 Checks
const drdoBase = ctx.window.thermalEngine.runBlizzardAutonomy72h(base, clim);
const drdoOpt = ctx.window.thermalEngine.runBlizzardAutonomy72h(opt, clim);
assert(drdoOpt.maxSkinIrDeltaC < 0.6 && drdoOpt.irStealthRating === 'LOW SIGNATURE', 'PUF shelter should achieve LOW SIGNATURE IR');
assert(drdoBase.maxSkinIrDeltaC > drdoOpt.maxSkinIrDeltaC * 10, 'Uninsulated concrete IR contrast should be >10x PUF');
assert.strictEqual(drdoOpt.mi17Sorties, 1, 'PUF optimal shelter must fit within 1 Mi-17V5 sortie');
assert.strictEqual(ctx.window.state.getComputedEngineering(opt, clim).mi17PayloadKg, 3000, 'Leh 3,505m Mi-17V5 payload must derate to 3,000 kg');
assert.strictEqual(ctx.window.state.getComputedEngineering(opt, { ...clim, elevation: 5400 }).mi17PayloadKg, 2200, 'Siachen 5,400m Mi-17V5 payload must derate to 2,200 kg');

const structBase = ctx.window.thermalEngine.evaluateStructuralAndSafety(base, clim);
const structOpt = ctx.window.thermalEngine.evaluateStructuralAndSafety(opt, clim);
assert.strictEqual(structBase.wallCondensationRisk, true, 'Plain concrete should flag condensation risk');
assert.strictEqual(structOpt.wallCondensationRisk, false, 'PUF 220mm should eliminate wall condensation risk');

// 4. Multi-Objective Pareto Optimizer & Sandbox Dynamic Tornado
const optUI = new ctx.window.OptimizerUI();
optUI.runOptimizationSearch();
assert.strictEqual(optUI.candidates.length, 3, 'Optimizer should return top 3 ranked candidates');
assert.strictEqual(optUI.candidates[0].rank, 1, 'First candidate should be Rank 1');

const sb = new ctx.window.SandboxUI();
sb.renderTornadoChart();
assert.strictEqual(sb.tornadoChart.cfg.data.datasets[0].data.length, 7, 'Dynamic tornado should evaluate 7 interventions');

// 5. ReportUI & AI Agent
ctx.window.state.shelterDesign = opt;
ctx.window.state.simulationResults = resOpt;
const repUI = new ctx.window.ReportUI();
repUI.renderDossier();
const repHtml = makeEl('engineeringReportContainer').innerHTML;
assert(repHtml.includes('DRDO Tactical Readiness'), 'Report must include DRDO section');
assert(repHtml.includes('IS 875'), 'Report must include IS 875 checks');

const ai = new ctx.window.SolarthermAI();
for (const q of ['wall material', 'solar pv', 'thermal mass', 'is my shelter warm enough?', 'check blizzard and DRDO IR']) {
  const ans = ai._generateResponse(q);
  assert(ans && ans.length > 80 && !ans.includes('undefined'), `AI response invalid for "${q}"`);
}

// 6. 12-Month Seasonal Annual Simulation using real NASA POWER monthly data
const annualData = JSON.parse(fs.readFileSync(path.join(root, 'data/ladakh_annual_climatology.json'), 'utf8'));
const lehMonths = annualData.sites.leh.months;
const annualOpt = ctx.window.thermalEngine.runAnnual12MonthSimulation(opt, clim, lehMonths);
const annualBase = ctx.window.thermalEngine.runAnnual12MonthSimulation(base, clim, lehMonths);
assert.strictEqual(annualOpt.monthly.length, 12, 'Annual simulation must have 12 months');
assert(annualOpt.annualAuxKWh < annualBase.annualAuxKWh * 0.25, 'Annual PUF aux heating must be <25% of concrete baseline');
assert(annualOpt.keroseneSavedLitersYr > 1000, 'Annual kerosene saved should exceed 1,000 L/yr');

// 7. Location Build Validity & 24h Weather Survival Verdict
const siachenClim = { ...clim, name: 'Siachen Forward Post', elevation: 5400, designWinterTemp: -40, windSpeed: 8.5, hourlyAmbient: Array(24).fill(-32), hourlyWindMps: Array(24).fill(8.5) };
const siachenBaseVal = ctx.window.thermalEngine.evaluateLocationBuildValidity(base, siachenClim);
assert.strictEqual(siachenBaseVal.siteValidToBuild, false, 'Plain concrete must NOT be valid at 5,400m Siachen');
assert.strictEqual(siachenBaseVal.willStayAtLocation, false, 'Plain concrete must fail survival check at Siachen');

const lehOptVal = ctx.window.thermalEngine.evaluateLocationBuildValidity(opt, clim);
assert.strictEqual(lehOptVal.siteValidToBuild, true, 'PUF optimal must be valid at Leh');
assert.strictEqual(lehOptVal.willStayAtLocation, true, 'PUF optimal must stay/survive at Leh');

// 8. Hot-Humid Soldier Relief Physics, WBGT, Evaporative Trap, & Hot Optimizer
const tezpurClim = {
  id: 'tezpur',
  name: 'Tezpur / Assam Sector (Hot & Humid)',
  lat: 26.6528, lon: 92.7926, elevation: 48,
  designWinterTemp: 37, solarGHI: 4.9, windSpeed: 2.1, airPressure: 100.7, airDensity: 1.13,
  climateMode: 'hot-humid',
  hourlyAmbient: [27, 27, 26, 26, 26, 27, 28, 30, 32, 34, 35, 36, 37, 37, 36, 35, 33, 32, 30, 29, 29, 28, 28, 27],
  hourlySolarGHI: [0, 0, 0, 0, 0, 15, 110, 290, 480, 640, 760, 820, 810, 730, 590, 400, 190, 40, 0, 0, 0, 0, 0, 0],
  hourlyWindMps: Array(24).fill(2.1),
  hourlyHumidityPct: [91, 92, 93, 93, 92, 90, 86, 82, 78, 75, 73, 72, 72, 74, 77, 81, 85, 88, 89, 90, 91, 91, 91, 91]
};
const hotBase = JSON.parse(JSON.stringify(base));
const resHotBase = ctx.window.thermalEngine.run24HourTransient(hotBase, tezpurClim);
assert.strictEqual(resHotBase.summary.isHotClimate, true, 'Tezpur must run in hot-climate mode');
assert(resHotBase.summary.peakIndoorWBGT >= 30.0, `Uncooled Tezpur shelter WBGT should indicate high heat stress, got ${resHotBase.summary.peakIndoorWBGT}`);

// Evaporative cooler in humid Tezpur must fail build validity check
const evapHumid = JSON.parse(JSON.stringify(hotBase));
evapHumid.coolingSystem = 'evaporative_cooler';
const evapVal = ctx.window.thermalEngine.evaluateLocationBuildValidity(evapHumid, tezpurClim);
assert.strictEqual(evapVal.siteValidToBuild, false, 'Evaporative cooler must be rejected in 80%+ RH humid Tezpur');

// Hot-Humid Relief Configuration (Cool-Roof + Low-SHGC + Bio-PCM 25 + Solar Desiccant AC)
const hotRelief = JSON.parse(JSON.stringify(hotBase));
hotRelief.wallMaterial = 'puf_composite';
hotRelief.wallThickness = 0.15;
hotRelief.roofMaterial = 'cool_roof_puf';
hotRelief.roofThickness = 0.16;
hotRelief.floorMaterial = 'insulated_aerogel_floor';
hotRelief.windowType = 'solar_control_shaded';
hotRelief.windowArea = 2.5;
hotRelief.thermalStorageType = 'bio_pcm_25_cooling';
hotRelief.thermalStorageMass = 500;
hotRelief.coolingSystem = 'solar_dehumid_ac';

const resHotRelief = ctx.window.thermalEngine.run24HourTransient(hotRelief, tezpurClim);
assert(resHotRelief.summary.peakIndoorWBGT < 27.0, `Hot relief WBGT must drop < 27.0°C SAFE, got ${resHotRelief.summary.peakIndoorWBGT}`);
assert(resHotRelief.summary.heatReliefDeltaC >= 8.0, `Must provide >= 8°C peak heat relief, got ${resHotRelief.summary.heatReliefDeltaC}`);

ctx.window.state.climateProfile = tezpurClim;
ctx.window.state.shelterDesign = hotBase;
const hotOptUI = new ctx.window.OptimizerUI();
hotOptUI.runOptimizationSearch();
assert.strictEqual(hotOptUI.candidates[0].res.summary.isHotClimate, true, 'Optimizer must evaluate hot-humid mode');
assert(hotOptUI.candidates[0].res.summary.peakIndoorWBGT < 27.5, 'Rank 1 hot optimizer candidate must achieve SAFE WBGT < 27.5°C');

const aiHotAns = ai._generateResponse('How to relieve soldiers in hot humid weather at Tezpur?');
assert(aiHotAns.includes('WBGT') && aiHotAns.includes('Desiccant'), 'AI agent must respond with WBGT & Desiccant guidance');

// 9. All-Weather Shelter Builder (5 Conditions) + Rainy/Monsoon ADRecommendations
const designerUI = new ctx.window.DesignerUI();
for (const cond of ['hot-arid', 'hot-humid', 'rainy', 'cold', 'snowy']) {
  designerUI.selectWeatherCondition(cond);
  designerUI.applyWeatherConditionPreset(cond);
  const st = ctx.window.state.shelterDesign;
  assert(st.wallMaterial && st.roofMaterial && st.windowType, `Preset invalid for ${cond}`);
}
const rainyRec = new ctx.window.ADRecommendations().analyse(
  ctx.window.state.shelterDesign,
  { elevation: 1484, designWinterTemp: 24, solarGHI: 2.8, climateMode: 'rainy' },
  null
);
assert(rainyRec.roofDesign.pitch.includes('32°'), 'Rainy recommendation must specify steep 32° monsoon runoff pitch');

// 10. DRDO Tactical Additions: ERV + Night Shutter, Hypoxia pO2, Microgrid, Modularity, Dynamic Dew Point, 7-Day Sequence, Hot FDM
const drdoOptCfg = JSON.parse(JSON.stringify(opt));
drdoOptCfg.ervEnabled = true;
drdoOptCfg.ervEfficiency = 0.80;
drdoOptCfg.nightShutter = true;
const resOptNoErv = ctx.window.thermalEngine.run24HourTransient(opt, clim);
const resOptWithErv = ctx.window.thermalEngine.run24HourTransient(drdoOptCfg, clim);
assert(resOptWithErv.summary.totalAuxHeatingKWh < resOptNoErv.summary.totalAuxHeatingKWh, 'ERV + Night Shutter must reduce aux heating');

const drdoWithErv = ctx.window.thermalEngine.runBlizzardAutonomy72h(drdoOptCfg, clim);
const drdoNoErv = ctx.window.thermalEngine.runBlizzardAutonomy72h(opt, clim);
assert.strictEqual(drdoWithErv.co2SteadyPpm, drdoNoErv.co2SteadyPpm, 'ERV must preserve fresh-air CO2 dilution');
assert(drdoWithErv.maxGlassIrDeltaC < drdoNoErv.maxGlassIrDeltaC, 'Night shutter must lower exterior glazing IR ΔT');
assert(drdoWithErv.microgrid.requiredPvKw > 0 && drdoWithErv.microgrid.requiredBatteryKWh > 0, 'Microgrid PV/LiFePO4 sizing must be positive');
assert(drdoWithErv.modularity.maxModuleKg > 0 && drdoWithErv.modularity.packability === 'MAN/MULE-PACKABLE', 'PUF modular panel must be man/mule-packable');

const drdoSiachen = ctx.window.thermalEngine.runBlizzardAutonomy72h(drdoOptCfg, siachenClim);
assert(drdoSiachen.pO2Kpa < 12.0 && drdoSiachen.recommendedO2FlowLpm > 0, 'Siachen 5400m must flag severe hypoxia & O2 enrichment');

const structSiachen = ctx.window.thermalEngine.evaluateStructuralAndSafety(base, siachenClim);
assert.strictEqual(structSiachen.permafrostRisk, true, 'Uninsulated slab at 5400m must flag permafrost risk');
assert(typeof structSiachen.dewPointC === 'number' && structSiachen.dewPointC > -15, 'Dynamic dew point must be computed');

const seq7d = ctx.window.thermalEngine.run7DayExtremeSequence(drdoOptCfg, clim);
assert(seq7d.totalAux7dKWh > resOptWithErv.summary.totalAuxHeatingKWh * 5, '7-day sequence must accumulate multi-day aux energy');
assert.strictEqual(seq7d.daily.length, 7, '7-day sequence must return 7 daily entries');

ctx.window.state.climateProfile = siachenClim;
ctx.window.state.shelterDesign = drdoOptCfg;
const aiDrdoAns = ai._generateResponse('Check ERV, hypoxia pO2, microgrid and 7-day blizzard');
assert(aiDrdoAns.includes('Hypoxia') && aiDrdoAns.includes('Microgrid') && aiDrdoAns.includes('ERV'), 'AI agent must report ERV, hypoxia pO2, and microgrid metrics');

const hotEng = ctx.window.state.getComputedEngineering(hotRelief, tezpurClim);
const hotFdm = valUI._runCrankNicolsonFDM(hotRelief, tezpurClim, hotEng);
assert(Math.max(...hotFdm.hourlyIndoor) < 28.0, `Hot-mode FDM must reflect active cooling (<28°C), got ${Math.max(...hotFdm.hourlyIndoor)}`);

const siachenRec = new ctx.window.ADRecommendations().analyse(drdoOptCfg, siachenClim, null);
assert.strictEqual(siachenRec.wallBlock.id, 'puf_composite', 'ADRecommendations must prioritize lightweight PUF over stone at 5400m');

console.log('ALL_SOLARTHERM_TESTS_PASSED');
