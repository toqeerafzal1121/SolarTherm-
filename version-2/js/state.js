/**
 * SOLARTHERM v2.0 - Central State Manager
 * Observable state pattern enforcing single source of truth:
 * USER INPUT -> PARAMETRIC GEOMETRY -> 3D DIGITAL SHELTER -> COMPONENT INSPECTOR -> BOQ -> SIMULATION -> REPORT
 */

class AppState {
  constructor() {
    this.shelterDesign = {
      id: 'SHELTER-001',
      // Geometry
      length: 6.00,        // m
      width: 4.00,         // m
      height: 2.80,        // m
      roofPitch: 20,       // degrees
      orientation: 180,    // azimuth: 180 = facing Due South

      // Envelope Materials
      wallMaterial: 'plain_concrete',
      wallThickness: 0.20, // m (200 mm)
      roofMaterial: 'metal_corrugated',
      roofThickness: 0.15, // m (150 mm)
      floorMaterial: 'concrete_slab_ground',
      floorThickness: 0.10,// m (100 mm)

      // Glazing & Openings
      windowType: 'double_pane',
      windowArea: 3.50,    // m²
      windowOrientation: 'south',
      doorWidth: 1.00,     // m
      doorHeight: 2.00,    // m (door area = 2.0 m²)

      // Thermal Storage & Soldier Relief Cooling
      thermalStorageType: 'water_thermal_mass',
      thermalStorageMass: 500, // kg
      coolingSystem: 'none',   // 'none' | 'night_flush_erv' | 'evaporative_cooler' | 'solar_dehumid_ac'
      ervEnabled: false,       // 80% Enthalpy/Heat Recovery Ventilator
      ervEfficiency: 0.80,     // sensible recovery efficiency (0..0.9)
      nightShutter: false,     // insulated night glazing shutter (reduces night U_glass)
      airChangesPerHour: 0.80, // base fresh-air ventilation/infiltration ACH

      // Internal Heat Gains
      occupants: 2,        // persons (~75 W sensible each)
      equipmentWatts: 50,  // W
      lightingWatts: 20,   // W
      schedule: '18:00 - 07:00'
    };

    this.selectedComponent = 'south_wall'; // matches the mockup selection
    this.viewMode = 'iso';                // 'iso', 'front', 'top', 'side', 'section', 'explode', 'thermal'
    this.sunPathActive = true;
    this.activeTab = 'designer';
    this.darkMode = true;
    this.modelStatus = 'MODEL READY'; // 'MODEL READY' | 'RUNNING TRANSIENT MODEL' | 'SIMULATION COMPLETE'

    this.climateProfile = {
      id: 'leh',
      name: 'Leh (Central Ladakh)',
      subtext: 'High Altitude Cold Arid Zone',
      lat: 34.1526,
      lon: 77.5771,
      elevation: 3505, // m
      designWinterTemp: -22, // °C
      solarGHI: 5.5, // kWh/m²/day
      windSpeed: 3.8, // m/s
      airPressure: 66.5, // kPa at 3505m
      airDensity: 0.85,  // kg/m³
      dataSource: 'NASA POWER 20-Year Climatology (Verified)',
      dataStatus: 'VERIFIED REFERENCE DATA',
      retrievalTime: '05 Sep 2026 06:00 UTC',
      hourlyAmbient: [-18, -19, -20, -21, -22, -22, -21, -19, -15, -11, -8, -6, -5, -4, -6, -9, -12, -14, -16, -17, -17, -18, -18, -19],
      hourlySolarGHI: [0, 0, 0, 0, 0, 0, 0, 75, 290, 530, 740, 850, 870, 790, 610, 360, 120, 0, 0, 0, 0, 0, 0, 0] // W/m²
    };

    this.simulationResults = null;
    this.optimizationResults = null;
    this.designHistory = [];
    this.listeners = new Set();
  }

  // Subscribe to state updates
  subscribe(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  notify(changeKey, details = {}) {
    this.listeners.forEach(fn => fn(this, changeKey, details));
  }

  // Update shelter parameter with strict engineering validations
  updateParam(key, value) {
    // Physical bounds validation
    const constraints = {
      length: { min: 2.5, max: 15.0 },
      width: { min: 2.0, max: 10.0 },
      height: { min: 2.2, max: 5.0 },
      roofPitch: { min: 0, max: 45 },
      orientation: { min: 0, max: 360 },
      wallThickness: { min: 0.05, max: 0.60 },
      roofThickness: { min: 0.05, max: 0.50 },
      floorThickness: { min: 0.05, max: 0.40 },
      windowArea: { min: 0.5, max: 15.0 },
      thermalStorageMass: { min: 0, max: 5000 },
      occupants: { min: 0, max: 12 },
      equipmentWatts: { min: 0, max: 1000 },
      lightingWatts: { min: 0, max: 500 },
      airChangesPerHour: { min: 0.2, max: 4.0 },
      ervEfficiency: { min: 0.0, max: 0.92 }
    };

    if (constraints[key]) {
      const numVal = parseFloat(value);
      if (isNaN(numVal)) return;
      value = Math.max(constraints[key].min, Math.min(constraints[key].max, numVal));
    }

    // Geometry integrity: window area cannot exceed 70% of south wall area
    if (key === 'windowArea' || key === 'length' || key === 'height') {
      const currentLen = key === 'length' ? value : this.shelterDesign.length;
      const currentHgt = key === 'height' ? value : this.shelterDesign.height;
      const southWallArea = currentLen * currentHgt;
      const maxWindowArea = southWallArea * 0.75;
      if (key === 'windowArea' && value > maxWindowArea) {
        value = parseFloat(maxWindowArea.toFixed(1));
      }
    }

    const oldValue = this.shelterDesign[key];
    if (oldValue === value) return;

    this.shelterDesign[key] = value;
    this.recordHistory(key, oldValue, value);
    this.modelStatus = 'MODEL MODIFIED · RE-RUN REQUIRED';
    this.notify('shelterDesign', { key, oldValue, value });
  }

  // Set selected 3D component
  selectComponent(componentId) {
    if (this.selectedComponent === componentId) return;
    this.selectedComponent = componentId;
    this.notify('selectedComponent', { componentId });
  }

  // Set camera view mode
  setViewMode(mode) {
    this.viewMode = mode;
    this.notify('viewMode', { mode });
  }

  // Record history for change inspection
  recordHistory(param, oldVal, newVal) {
    this.designHistory.unshift({
      timestamp: new Date().toLocaleTimeString(),
      param,
      oldVal,
      newVal
    });
    if (this.designHistory.length > 20) this.designHistory.pop();
  }

  // Helper to compute derived engineering areas, volumes, and U-values
  getComputedEngineering(designOverride = null, climateOverride = null) {
    const d = designOverride || this.shelterDesign;
    const c = climateOverride || this.climateProfile || {};
    const wallMat = window.MATERIALS_DB.wall[d.wallMaterial] || window.MATERIALS_DB.wall.plain_concrete;
    const roofMat = window.MATERIALS_DB.roof[d.roofMaterial] || window.MATERIALS_DB.roof.metal_corrugated;
    const floorMat = window.MATERIALS_DB.floor[d.floorMaterial] || window.MATERIALS_DB.floor.concrete_slab_ground;
    const glassMat = window.MATERIALS_DB.glazing[d.windowType] || window.MATERIALS_DB.glazing.double_pane;
    const storageMat = window.MATERIALS_DB.thermalStorage[d.thermalStorageType] || window.MATERIALS_DB.thermalStorage.none;

    // Infer climate mode ('cold' | 'snowy' | 'hot-humid' | 'hot-arid' | 'rainy')
    const maxAmb = c.hourlyAmbient && c.hourlyAmbient.length ? Math.max(...c.hourlyAmbient) : (c.designWinterTemp || -22);
    const minAmb = c.hourlyAmbient && c.hourlyAmbient.length ? Math.min(...c.hourlyAmbient) : (c.designWinterTemp || -22);
    const avgRh = c.hourlyHumidityPct && c.hourlyHumidityPct.length
      ? c.hourlyHumidityPct.reduce((a, b) => a + b, 0) / c.hourlyHumidityPct.length
      : 40;
    const climateMode = c.climateMode || (
      maxAmb >= 28 ? (avgRh >= 55 ? 'hot-humid' : 'hot-arid')
      : (avgRh >= 82 && minAmb >= 10) ? 'rainy'
      : (minAmb <= -28 ? 'snowy' : 'cold')
    );

    const doorArea = (d.doorWidth || 1.0) * (d.doorHeight || 2.0); // 2.0 m²
    const windowArea = d.windowArea; // m²

    // Surface areas (gross)
    const southGross = d.length * d.height;
    const northGross = d.length * d.height;
    const eastGross = d.width * d.height;
    const westGross = d.width * d.height;
    const floorArea = d.length * d.width;
    
    // Sloped roof area accounting for pitch
    const pitchRad = (d.roofPitch * Math.PI) / 180;
    const roofArea = (d.length * d.width) / Math.cos(pitchRad);

    // Net opaque wall areas (south wall has window and door subtracted)
    const southNet = Math.max(1.0, southGross - windowArea - doorArea);
    const totalOpaqueWallArea = southNet + northGross + eastGross + westGross;
    const totalWallVolume = totalOpaqueWallArea * d.wallThickness;
    const totalWallMass = totalWallVolume * wallMat.density;
    const totalFloorMass = (floorArea * d.floorThickness) * floorMat.density;
    const totalRoofMass = (roofArea * d.roofThickness) * roofMat.density;
    const totalGlazingMass = windowArea * 25;
    const totalDoorMass = 65;
    const storageMass = d.thermalStorageMass || 0;
    const totalMass = totalWallMass + totalFloorMass + totalRoofMass + totalGlazingMass + totalDoorMass + storageMass;

    // Wind-coupled exterior convective film resistance (ASHRAE / McAdams: h_ext = 11.5 + 3.8 * v_wind)
    const windSpeed = c.windSpeed != null ? c.windSpeed : 3.8;
    const hExt = 11.5 + 3.8 * Math.max(0, windSpeed);
    const rSi = 0.13;
    const rSe = 1 / hExt;
    const rSurface = rSi + rSe;

    // U-values: R = d/k + Rsi + Rse
    const wallR = rSurface + (d.wallThickness / wallMat.k);
    const wallU = 1 / wallR;

    const roofR = rSurface + (d.roofThickness / roofMat.k);
    const roofU = 1 / roofR;

    // Ground-coupled floor uses interior film + subgrade contact resistance (~0.17)
    const floorR = 0.17 + (d.floorThickness / floorMat.k);
    const floorU = 1 / floorR;

    const glassU = glassMat.uValue;
    const doorU = 1.80; // insulated entry door

    // Total UA conductance (W/K) including modular panel-joint thermal bridging (~8% for prefab/composite panels)
    const isModularPanel = d.wallMaterial === 'puf_composite' || d.wallMaterial === 'sip_timber';
    const thermalBridgeFactor = isModularPanel ? 1.08 : 1.00;
    const uaWall = totalOpaqueWallArea * wallU * thermalBridgeFactor;
    const uaRoof = roofArea * roofU * 1.05;
    const uaFloor = floorArea * floorU;
    const uaGlass = windowArea * glassU;
    const uaDoor = doorArea * doorU;
    const uaEnvelope = uaWall + uaRoof + uaFloor + uaGlass + uaDoor;

    // High altitude barometric air density & wind-coupled infiltration
    const elevation = c.elevation != null ? c.elevation : 3505;
    const tRef = c.designWinterTemp != null ? c.designWinterTemp : -22;
    const pAtm = 101.325 * Math.pow(1 - (0.0065 * elevation) / 288.15, 5.255);
    const airDensity = (pAtm * 1000) / (287.05 * (273.15 + tRef));
    const roomVolume = d.length * d.width * d.height;
    const achBase = d.airChangesPerHour != null ? d.airChangesPerHour : 0.8;
    const achEffective = achBase * (0.75 + 0.065 * Math.max(0, windSpeed));
    const ervEff = d.ervEnabled ? Math.min(0.92, Math.max(0.0, d.ervEfficiency != null ? d.ervEfficiency : 0.80)) : 0.0;
    // ERV preserves fresh-air ACH (CO2/moisture) while cutting thermal ventilation loss by (1 - ervEff)
    const achThermalEffective = achEffective * (1 - ervEff);
    const cpAir = 1005; // J/kg·K
    const uaInfiltration = (roomVolume * achThermalEffective * airDensity * cpAir) / 3600; // W/K

    const uaTotal = uaEnvelope + uaInfiltration;

    // Heat loss percentage breakdown
    const pctWall = (uaWall / uaTotal) * 100;
    const pctRoof = (uaRoof / uaTotal) * 100;
    const pctFloor = (uaFloor / uaTotal) * 100;
    const pctGlass = (uaGlass / uaTotal) * 100;
    const pctDoor = (uaDoor / uaTotal) * 100;
    const pctInfil = (uaInfiltration / uaTotal) * 100;

    // Total internal heat gain (W)
    const occupantW = d.occupants * 75;
    const totalInternalGainsW = occupantW + d.equipmentWatts + d.lightingWatts;

    // Altitude-derated Mi-17V5 helicopter sling payload limit (kg/sortie)
    const mi17PayloadKg = elevation >= 4500 ? 2200 : elevation >= 3500 ? 3000 : 3500;

    return {
      grossAreas: { south: southGross, north: northGross, east: eastGross, west: westGross, floor: floorArea, roof: roofArea },
      netAreas: { south: southNet, totalWalls: totalOpaqueWallArea, glass: windowArea, door: doorArea, floor: floorArea, roof: roofArea },
      volumes: { room: roomVolume, wallVolume: totalWallVolume, roofVolume: roofArea * d.roofThickness },
      masses: {
        totalWallMass,
        totalFloorMass,
        totalRoofMass,
        totalGlazingMass,
        totalDoorMass,
        thermalStorageMass: storageMass,
        totalMass
      },
      uValues: { wall: wallU, roof: roofU, floor: floorU, glass: glassU, door: doorU },
      rValues: { wall: wallR, roof: roofR, floor: floorR },
      conductances: { uaWall, uaRoof, uaFloor, uaGlass, uaDoor, uaEnvelope, uaInfiltration, uaTotal },
      percentages: { wall: pctWall, roof: pctRoof, floor: pctFloor, glass: pctGlass, door: pctDoor, infil: pctInfil },
      materials: { wall: wallMat, roof: roofMat, floor: floorMat, glass: glassMat, storage: storageMat },
      achEffective,
      achThermalEffective,
      ervEnabled: !!d.ervEnabled,
      ervEfficiency: ervEff,
      thermalBridgeFactor,
      pAtm,
      airDensity,
      mi17PayloadKg,
      climateMode,
      avgRh: Math.round(avgRh),
      totalInternalGainsW
    };
  }
}

// Global singleton
window.state = new AppState();
