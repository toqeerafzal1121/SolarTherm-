/**
 * SOLARTHERM v2.0 - Transient Thermal Modeling Engine
 * Physics-based reduced-order lumped capacitance nodal solver for high-altitude cold climate shelters.
 * 
 * Mathematical Framework:
 * C_eff * d(T_in)/dt = Q_solar + Q_internal - sum(U_i * A_i)*(T_in - T_amb) - Q_infilt - Q_storage
 *
 * Accounts for:
 * - High altitude barometric pressure & air density derating (3505m: P=66.5 kPa, rho=0.85 kg/m³)
 * - Vertical south aperture solar geometry with ground snow reflection (albedo = 0.60)
 * - Apparent heat capacity phase change material (PCM) latent energy storage
 * - Hourly 24-hour transient integration (dt = 300s)
 */

class ThermalEngine {
  constructor() {
    this.timeStepSeconds = 300; // 5 minute numerical time step
  }

  /**
   * Stull (2011) Wet-Bulb Temperature & Indoor WBGT / Heat Index (°C)
   * Used by DIPAS / Indian Army to assess heat-stroke & heat-exhaustion stress.
   */
  computeHeatStressMetrics(tempC, rhPct) {
    const rh = Math.max(5, Math.min(99, rhPct || 45));
    const T = tempC;
    const Tw =
      T * Math.atan(0.151977 * Math.sqrt(rh + 8.313659)) +
      Math.atan(T + rh) -
      Math.atan(rh - 1.676331) +
      0.00391838 * Math.pow(rh, 1.5) * Math.atan(0.023101 * rh) -
      4.686035;
    // Indoor shaded WBGT (ISO 7243): 0.7 * Tw + 0.3 * T_db
    const wbgt = 0.7 * Tw + 0.3 * T;

    // Rothfusz Heat Index (valid >= 26°C)
    let heatIndexC = T;
    if (T >= 26.0) {
      const Tf = T * 1.8 + 32;
      const hiF =
        -42.379 + 2.04901523 * Tf + 10.14333127 * rh - 0.22475541 * Tf * rh -
        0.00683783 * Tf * Tf - 0.05481717 * rh * rh + 0.00122874 * Tf * Tf * rh +
        0.00085282 * Tf * rh * rh - 0.00000199 * Tf * Tf * rh * rh;
      heatIndexC = (hiF - 32) / 1.8;
    }

    let risk = 'SAFE';
    if (wbgt >= 32.0) risk = 'EXTREME HEATSTROKE RISK';
    else if (wbgt >= 30.0) risk = 'HIGH HEAT STRESS';
    else if (wbgt >= 27.5) risk = 'MODERATE CAUTION';

    return {
      wetBulbC: parseFloat(Tw.toFixed(1)),
      wbgtC: parseFloat(wbgt.toFixed(1)),
      heatIndexC: parseFloat(heatIndexC.toFixed(1)),
      risk
    };
  }

  run24HourTransient(shelterDesign, climateProfile, options = {}) {
    const d = shelterDesign;
    const c = climateProfile;
    const eng = window.state.getComputedEngineering(d, c);
    const isHotClimate = eng.climateMode === 'hot-humid' || eng.climateMode === 'hot-arid';
    const isRainyClimate = eng.climateMode === 'rainy';
    const isWarmClimate = isHotClimate || isRainyClimate;
    const coolingSys = d.coolingSystem || 'none';

    // Altitude air properties
    const elevation = c.elevation != null ? c.elevation : 3505;
    const tAirRef = c.designWinterTemp != null ? c.designWinterTemp : (isWarmClimate ? 32 : -22);
    const P_atm = 101.325 * Math.pow(1 - (0.0065 * elevation) / 288.15, 5.255); // kPa
    const rho_air = (P_atm * 1000) / (287.05 * (273.15 + tAirRef)); // kg/m³
    const cp_air = 1005; // J/kg·K

    // Air volume & effective thermal capacitance of room air
    const roomVolume = d.length * d.width * d.height;
    const airCapacitance = roomVolume * rho_air * cp_air; // J/K

    // Structural effective capacitance (interior 50mm participation of envelope)
    const structCapacitance = eng.netAreas.totalWalls * 0.05 * eng.materials.wall.density * eng.materials.wall.cp * 0.4;
    const C_room_effective = airCapacitance + structCapacitance;

    // Thermal Storage Medium Capacitance
    const storageMat = eng.materials.storage;
    const m_storage = d.thermalStorageMass; // kg
    let C_storage_sensible = m_storage * (storageMat.cp || 1000); // J/K
    const isPCM = storageMat.latentHeat && storageMat.latentHeat > 0;
    const Tm_pcm = storageMat.phaseTemp || 21.0;
    const dTm = 3.0; // melting window +/- 1.5°C

    // Envelope conductance UA (W/K) separated into above-ground & ground-coupled floor
    const UA_floor = eng.conductances.uaFloor;
    const UA_glass_day = eng.conductances.uaGlass;
    const nightGlassU = d.nightShutter ? (1 / ((1 / eng.uValues.glass) + 1.2)) : eng.uValues.glass;
    const UA_glass_night = d.windowArea * nightGlassU;
    const UA_aboveGround_base = Math.max(0, eng.conductances.uaEnvelope - UA_floor - UA_glass_day);
    const UA_envelope = eng.conductances.uaEnvelope;
    const T_ground = isWarmClimate
      ? Math.max(18.0, Math.min(...(c.hourlyAmbient || [24])) - 2.0) // earth sink in hot/monsoon climates
      : Math.min(2.0, (tAirRef * 0.35) - 1.0);

    // Base Infiltration parameters (wind-coupled per hour + ERV heat recovery)
    const achBase = d.airChangesPerHour != null ? d.airChangesPerHour : (isWarmClimate ? 1.0 : 0.8);
    const ervEff = eng.ervEnabled ? eng.ervEfficiency : 0.0;
    const refWind = c.windSpeed != null ? c.windSpeed : 3.8;
    const UA_infiltration = eng.conductances.uaInfiltration;
    const UA_total = UA_envelope + UA_infiltration;

    // Glazing & Roof Solar Reflectance (Cool Roof SRI)
    const glassSHGC = eng.materials.glass.shgc || 0.70;
    const southGlassArea = d.windowArea;
    const roofAbsorptivity = 1 - (eng.materials.roof.solarReflectance != null ? eng.materials.roof.solarReflectance : 0.45);
    const wallAbsorptivity = 0.55;
    const orientOffsets = { south: 0, west: 90, north: 180, east: 270 };
    const bldgAz = ((d.orientation != null ? d.orientation : 180) % 360 + 360) % 360;
    const winOffset = orientOffsets[d.windowOrientation || 'south'] || 0;
    const glazingAzimuth = (bldgAz + winOffset) % 360;
    const simDate = options.date || (isWarmClimate ? new Date(2026, 5, 15) : new Date(2026, 0, 15));
    const hourlySolarArr = (c.hourlySolarGHI && c.hourlySolarGHI.length >= 24)
      ? c.hourlySolarGHI
      : Array(24).fill(0);
    const hourlyRhArr = (c.hourlyHumidityPct && c.hourlyHumidityPct.length >= 24)
      ? c.hourlyHumidityPct
      : Array(24).fill(isWarmClimate ? 78 : 40);
    const solarGeom = (window.solarEngine && typeof window.solarEngine.computeHourlySolarGeometry === 'function')
      ? window.solarEngine.computeHourlySolarGeometry(
          c.lat || 34.1526,
          c.lon || 77.5771,
          simDate,
          hourlySolarArr,
          glazingAzimuth
        )
      : null;

    // Internal gains schedule (W)
    const occupantW = d.occupants * 75;
    const baseEquipLightingW = d.equipmentWatts + d.lightingWatts;

    // Simulation arrays
    const timeSeries = {
      hours: [],
      tAmbient: [],
      tIndoor: [],
      tStorage: [],
      qSolarGain: [],
      qEnvelopeLoss: [],
      qInfiltrationLoss: [],
      qStorageHeatFlow: [],
      qAuxiliaryHeating: [],
      wbgtIndoor: [],
      rhIndoor: []
    };

    // Initial boundary conditions (passive free-running + parallel thermostatic for aux energy)
    let T_in = isWarmClimate ? (c.hourlyAmbient[0] || 26.0) : -5.0;
    let T_storage = isWarmClimate ? (c.hourlyAmbient[0] || 26.0) : -2.0;
    let T_in_th = isWarmClimate ? Math.min(26.0, c.hourlyAmbient[0] || 24.0) : 18.0;
    let T_storage_th = isWarmClimate ? Math.min(26.0, c.hourlyAmbient[0] || 24.0) : 18.0;

    // Run 2 warm-up diurnal cycles to achieve steady-periodic condition
    for (let cycle = 0; cycle < 3; cycle++) {
      for (let h = 0; h < 24; h++) {
        const t_amb_hour = c.hourlyAmbient[h];
        const rh_amb_hour = hourlyRhArr[h];
        const ghi_hour = hourlySolarArr[h] || 0;
        const wind_hour = (c.hourlyWindMps && c.hourlyWindMps[h] != null) ? c.hourlyWindMps[h] : refWind;
        const hExt = 11.5 + 3.8 * Math.max(0, wind_hour);

        // Night-flush cross ventilation (warm/rainy) or ERV bypass overheat purge (cold >26°C)
        let effectiveAch = achBase * (0.75 + 0.065 * Math.max(0, wind_hour));
        let thermalAch = effectiveAch * (1 - ervEff);
        if (isWarmClimate && (coolingSys === 'night_flush_erv' || coolingSys === 'none') && t_amb_hour < T_in - 0.8) {
          effectiveAch = coolingSys === 'night_flush_erv' ? 4.0 : 2.2;
          thermalAch = effectiveAch; // free night-flush bypasses ERV
        } else if (isWarmClimate && coolingSys === 'solar_dehumid_ac') {
          effectiveAch = Math.max(0.45, effectiveAch);
          thermalAch = effectiveAch * (1 - ervEff);
        } else if (!isWarmClimate && T_in > 26.0 && t_amb_hour < T_in) {
          // Operable daytime ERV bypass / ridge purge prevents +50°C greenhouse overheating
          const purgeFactor = Math.min(4.5, 1.5 + (T_in - 26.0) * 0.6);
          thermalAch = Math.max(thermalAch, purgeFactor);
        }
        const UA_inf_hour = (roomVolume * thermalAch * rho_air * cp_air) / 3600;
        const UA_aboveGround = UA_aboveGround_base + ((d.nightShutter && ghi_hour < 20) ? UA_glass_night : UA_glass_day);

        // Vertical glazing irradiance from SolarEngine
        const I_vertical_glazing = (solarGeom && solarGeom.surfaces && solarGeom.surfaces.glazing[h])
          ? solarGeom.surfaces.glazing[h].total
          : (ghi_hour > 0 ? ghi_hour * 1.60 : 0);
        const I_roof = (solarGeom && solarGeom.surfaces && solarGeom.surfaces.roof[h])
          ? solarGeom.surfaces.roof[h].total
          : ghi_hour;

        // Opaque solar-air roof & wall conductive solar heat gain (tropical/desert/monsoon)
        const Q_opaque_solair = isWarmClimate
          ? (eng.conductances.uaRoof * ((roofAbsorptivity * I_roof) / hExt) +
             eng.conductances.uaWall * ((wallAbsorptivity * 0.40 * ghi_hour) / hExt))
          : 0;

        let hSumTIn = 0, hSumTStor = 0, hSumQSolar = 0, hSumQEnv = 0, hSumQInf = 0, hSumQStor = 0, hSumQAux = 0, hSumWbgt = 0, hSumRh = 0;

        // 12 time-steps per hour (dt = 300s)
        for (let step = 0; step < 12; step++) {
          const Q_solar_glass = southGlassArea * glassSHGC * I_vertical_glazing;
          const Q_solar = Q_solar_glass + Q_opaque_solair;

          const isEveningMorning = h >= 18 || h <= 7;
          const Q_internal = isEveningMorning ? (occupantW + baseEquipLightingW) : (occupantW * 0.3 + 20);

          const Q_env_loss = UA_aboveGround * (T_in - t_amb_hour) + UA_floor * (T_in - T_ground);
          const Q_inf_loss = UA_inf_hour * (T_in - t_amb_hour);

          // Active Soldier Relief Cooling / Monsoon Dehumidification (W removed) & Indoor RH modification
          const computeCooling = (tAir) => {
            let qCool = 0;
            let rh = rh_amb_hour;
            if (isWarmClimate) {
              if (coolingSys === 'solar_dehumid_ac' && (tAir > 24.5 || (isRainyClimate && rh_amb_hour > 70))) {
                qCool = isRainyClimate
                  ? Math.min(1800, Math.max(350, (tAir - 22.0) * 320))
                  : Math.min(2800, Math.max(400, (tAir - 23.5) * 450));
                rh = Math.max(45, rh_amb_hour - 28);
              } else if (coolingSys === 'evaporative_cooler' && tAir > 25.0) {
                const evapEff = Math.max(0.05, Math.min(0.85, (80 - rh_amb_hour) / 65));
                qCool = 1800 * evapEff;
                rh = Math.min(96, rh_amb_hour + 18);
              } else if (coolingSys === 'night_flush_erv') {
                rh = Math.max(35, rh_amb_hour - 4);
              }
            }
            return { qCool, rh };
          };

          const { qCool: Q_active_cool, rh: rh_in } = computeCooling(T_in);

          // Thermal Storage Heat Exchange (passive)
          const hA_storage = m_storage > 0 ? Math.max(10, (m_storage / 100) * 14) : 0;
          const Q_to_storage = hA_storage * (T_in - T_storage);

          let C_storage_eff = C_storage_sensible;
          if (isPCM && Math.abs(T_storage - Tm_pcm) <= dTm / 2) {
            C_storage_eff += (m_storage * storageMat.latentHeat) / dTm;
          }

          // Semi-implicit Backward Euler room energy balance (passive)
          const dt = this.timeStepSeconds;
          const G_total = UA_aboveGround + UA_floor + UA_inf_hour + hA_storage;
          const rhsIn =
            (C_room_effective / dt) * T_in +
            Q_solar +
            Q_internal -
            Q_active_cool +
            (UA_aboveGround + UA_inf_hour) * t_amb_hour +
            UA_floor * T_ground +
            hA_storage * T_storage;
          T_in = rhsIn / ((C_room_effective / dt) + G_total);

          if (m_storage > 0) {
            const dT_storage = (hA_storage * (T_in - T_storage) * dt) / Math.max(1000, C_storage_eff);
            T_storage += dT_storage;
          } else {
            T_storage = T_in;
          }

          // Parallel Thermostatic Energy Balance for Auxiliary Heating (<18°C) / Cooling & Dehumidification (>26°C)
          // Properly credits thermal storage charging during day & discharging at night
          let Q_aux = 0;
          if (isWarmClimate) {
            const T_cool_set = 26.0;
            const { qCool: Q_active_cool_th } = computeCooling(T_in_th);
            const rhsInTh =
              (C_room_effective / dt) * T_in_th +
              Q_solar +
              Q_internal -
              Q_active_cool_th +
              (UA_aboveGround + UA_inf_hour) * t_amb_hour +
              UA_floor * T_ground +
              hA_storage * T_storage_th;
            const T_in_th_free = rhsInTh / ((C_room_effective / dt) + G_total);
            if (T_in_th_free > T_cool_set) {
              const Q_extra_cool = ((C_room_effective / dt) + G_total) * (T_in_th_free - T_cool_set);
              T_in_th = T_cool_set;
              Q_aux = Q_extra_cool + (Q_active_cool_th > 0 ? Q_active_cool_th / 3.2 : 0);
            } else {
              T_in_th = T_in_th_free;
              Q_aux = Q_active_cool_th > 0 ? Q_active_cool_th / 3.2 : 0;
            }
          } else {
            const T_comfort_set = 18.0;
            const rhsInTh =
              (C_room_effective / dt) * T_in_th +
              Q_solar +
              Q_internal +
              (UA_aboveGround + UA_inf_hour) * t_amb_hour +
              UA_floor * T_ground +
              hA_storage * T_storage_th;
            const T_in_th_free = rhsInTh / ((C_room_effective / dt) + G_total);
            if (T_in_th_free < T_comfort_set) {
              Q_aux = Math.max(0, ((C_room_effective / dt) + G_total) * (T_comfort_set - T_in_th_free));
              T_in_th = T_comfort_set;
            } else {
              Q_aux = 0;
              T_in_th = T_in_th_free;
            }
          }

          let C_storage_th_eff = C_storage_sensible;
          if (isPCM && Math.abs(T_storage_th - Tm_pcm) <= dTm / 2) {
            C_storage_th_eff += (m_storage * storageMat.latentHeat) / dTm;
          }
          if (m_storage > 0) {
            T_storage_th += (hA_storage * (T_in_th - T_storage_th) * dt) / Math.max(1000, C_storage_th_eff);
          } else {
            T_storage_th = T_in_th;
          }

          if (cycle === 2) {
            const stress = this.computeHeatStressMetrics(T_in, rh_in);
            hSumTIn += T_in;
            hSumTStor += T_storage;
            hSumQSolar += Q_solar;
            hSumQEnv += isWarmClimate ? Math.abs(Q_env_loss) : Math.max(0, Q_env_loss);
            hSumQInf += isWarmClimate ? Math.abs(Q_inf_loss) : Math.max(0, Q_inf_loss);
            hSumQStor += Q_to_storage;
            hSumQAux += Q_aux;
            hSumWbgt += stress.wbgtC;
            hSumRh += rh_in;

            if (step === 11) {
              timeSeries.hours.push(`${h.toString().padStart(2, '0')}:00`);
              timeSeries.tAmbient.push(parseFloat(t_amb_hour.toFixed(1)));
              timeSeries.tIndoor.push(parseFloat((hSumTIn / 12).toFixed(1)));
              timeSeries.tStorage.push(parseFloat((hSumTStor / 12).toFixed(1)));
              timeSeries.qSolarGain.push(Math.round(hSumQSolar / 12));
              timeSeries.qEnvelopeLoss.push(Math.round(hSumQEnv / 12));
              timeSeries.qInfiltrationLoss.push(Math.round(hSumQInf / 12));
              timeSeries.qStorageHeatFlow.push(Math.round(hSumQStor / 12));
              timeSeries.qAuxiliaryHeating.push(Math.round(hSumQAux / 12));
              timeSeries.wbgtIndoor.push(parseFloat((hSumWbgt / 12).toFixed(1)));
              timeSeries.rhIndoor.push(Math.round(hSumRh / 12));
            }
          }
        }
      }
    }

    // Daily energy sums over the 24 hourly intervals (kWh/day)
    const sum24 = (arr) => arr.slice(0, 24).reduce((a, b) => a + b, 0);
    const totalSolarKWh = parseFloat((sum24(timeSeries.qSolarGain) / 1000).toFixed(1));
    const totalEnvLossKWh = parseFloat((sum24(timeSeries.qEnvelopeLoss) / 1000).toFixed(1));
    const totalInfLossKWh = parseFloat((sum24(timeSeries.qInfiltrationLoss) / 1000).toFixed(1));
    const totalAuxHeatingKWh = parseFloat((sum24(timeSeries.qAuxiliaryHeating) / 1000).toFixed(1));

    // Add 24:00 closure point
    timeSeries.hours.push('24:00');
    timeSeries.tAmbient.push(timeSeries.tAmbient[0]);
    timeSeries.tIndoor.push(timeSeries.tIndoor[0]);
    timeSeries.tStorage.push(timeSeries.tStorage[0]);
    timeSeries.qSolarGain.push(0);
    timeSeries.qEnvelopeLoss.push(timeSeries.qEnvelopeLoss[0]);
    timeSeries.qInfiltrationLoss.push(timeSeries.qInfiltrationLoss[0]);
    timeSeries.qStorageHeatFlow.push(timeSeries.qStorageHeatFlow[0]);
    timeSeries.qAuxiliaryHeating.push(timeSeries.qAuxiliaryHeating[0]);
    timeSeries.wbgtIndoor.push(timeSeries.wbgtIndoor[0]);
    timeSeries.rhIndoor.push(timeSeries.rhIndoor[0]);

    const temps24 = timeSeries.tIndoor.slice(0, 24);
    const minIndoor = Math.min(...temps24);
    const maxIndoor = Math.max(...temps24);
    const avgIndoor = parseFloat((temps24.reduce((a, b) => a + b, 0) / 24).toFixed(1));
    const peakIndoorWBGT = Math.max(...timeSeries.wbgtIndoor.slice(0, 24));
    const ambientMax = Math.max(...c.hourlyAmbient);
    const ambientMin = Math.min(...c.hourlyAmbient);
    const peakAmbientStress = this.computeHeatStressMetrics(ambientMax, Math.min(...hourlyRhArr));
    const peakIndoorStress = this.computeHeatStressMetrics(maxIndoor, timeSeries.rhIndoor[temps24.indexOf(maxIndoor)] || 60);

    // Site-aware uninsulated reference shelter baseline (plain concrete, double pane, uninsulated floor)
    let baselineAuxKWh = options.referenceAuxKWh;
    if (baselineAuxKWh == null && !options._isReference) {
      const refDesign = {
        ...d,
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
      const refSim = this.run24HourTransient(refDesign, c, { ...options, _isReference: true });
      baselineAuxKWh = Math.max(1, refSim.summary.totalAuxHeatingKWh);
    } else if (baselineAuxKWh == null) {
      baselineAuxKWh = Math.max(1, totalAuxHeatingKWh);
    }
    const energySavingsPct = Math.max(0, Math.round(((baselineAuxKWh - totalAuxHeatingKWh) / baselineAuxKWh) * 100));
    // Cold: kerosene 9.8 kWh/L derated by altitude barometric combustion efficiency; Hot: diesel genset 3.6 kWh_e/L
    const combustionDerate = Math.max(0.62, Math.min(1.0, Math.pow(P_atm / 101.325, 0.25)));
    const fuelFactor = isWarmClimate ? (3.6 * combustionDerate) : (9.8 * combustionDerate);
    const keroseneSavedLiters = parseFloat((Math.max(0, baselineAuxKWh - totalAuxHeatingKWh) / fuelFactor).toFixed(1));
    const comfortHours = isWarmClimate
      ? temps24.filter(t => t >= 18.0 && t <= 27.5).length
      : temps24.filter(t => t >= 15.0 && t <= 27.5).length;

    return {
      timeSeries,
      summary: {
        climateMode: eng.climateMode,
        isHotClimate,
        isRainyClimate,
        isWarmClimate,
        minIndoor,
        maxIndoor,
        avgIndoor,
        ambientMin,
        ambientMax,
        heatReliefDeltaC: parseFloat((ambientMax - maxIndoor).toFixed(1)),
        peakIndoorWBGT,
        peakHeatIndexC: peakIndoorStress.heatIndexC,
        wbgtRiskLevel: peakIndoorStress.risk,
        outdoorWBGT: peakAmbientStress.wbgtC,
        totalSolarKWh,
        totalEnvLossKWh,
        totalInfLossKWh,
        totalAuxHeatingKWh,
        energySavingsPct,
        keroseneSavedLiters,
        uaTotal: parseFloat(UA_total.toFixed(1)),
        comfortHours,
        solarGeometryActive: !!solarGeom
      }
    };
  }

  /**
   * DRDO Defense Check: 72-Hour Blizzard Autonomy, Indoor CO2/Hypoxia & IR Thermal Signature
   * Simulates 3 consecutive overcast/storm days (15% GHI, 1.5x wind speed, -3°C storm drop).
   */
  runBlizzardAutonomy72h(shelterDesign, climateProfile) {
    const d = shelterDesign;
    const c = climateProfile;
    const eng = window.state.getComputedEngineering(d, c);

    // Start from steady-periodic 24h ending temperature
    const base24 = this.run24HourTransient(d, c, { _isReference: true });
    let T_in = base24.timeSeries.tIndoor[0];
    let T_storage = base24.timeSeries.tStorage[0];
    let T_in_th = 18.0;
    let T_storage_th = 18.0;

    const elevation = c.elevation || 3505;
    const P_atm = 101.325 * Math.pow(1 - (0.0065 * elevation) / 288.15, 5.255);
    const rho_air = (P_atm * 1000) / (287.05 * (273.15 + (c.designWinterTemp || -22)));
    const cp_air = 1005;
    const roomVolume = d.length * d.width * d.height;
    const airCap = roomVolume * rho_air * cp_air;
    const structCap = eng.netAreas.totalWalls * 0.05 * eng.materials.wall.density * eng.materials.wall.cp * 0.4;
    const C_room = airCap + structCap;

    const storageMat = eng.materials.storage;
    const m_storage = d.thermalStorageMass || 0;
    const C_stor_sens = m_storage * (storageMat.cp || 1000);
    const isPCM = storageMat.latentHeat && storageMat.latentHeat > 0;
    const Tm_pcm = storageMat.phaseTemp || 21.0;
    const dTm = 3.0;

    const UA_floor = eng.conductances.uaFloor;
    const UA_glass_day = eng.conductances.uaGlass;
    const nightGlassU = d.nightShutter ? (1 / ((1 / eng.uValues.glass) + 1.2)) : eng.uValues.glass;
    const UA_glass_night = d.windowArea * nightGlassU;
    const UA_aboveGround_base = Math.max(0, eng.conductances.uaEnvelope - UA_floor - UA_glass_day);
    const T_ground = Math.min(2.0, ((c.designWinterTemp != null ? c.designWinterTemp : -22) * 0.35) - 1.0);
    const achBase = d.airChangesPerHour != null ? d.airChangesPerHour : 0.8;
    const ervEff = eng.ervEnabled ? eng.ervEfficiency : 0.0;
    const refWind = c.windSpeed != null ? c.windSpeed : 3.8;
    const glassSHGC = eng.materials.glass.shgc || 0.70;
    const occupantW = d.occupants * 75;
    const baseEquipLightingW = d.equipmentWatts + d.lightingWatts;

    const dt = this.timeStepSeconds;
    const hourlyIndoor72 = [];
    let totalAux72KWh = 0;

    for (let hTotal = 0; hTotal < 72; hTotal++) {
      const h = hTotal % 24;
      const t_amb = (c.hourlyAmbient[h] != null ? c.hourlyAmbient[h] : -20) - 3.0; // -3°C storm drop
      const ghi_storm = (c.hourlySolarGHI && c.hourlySolarGHI[h] ? c.hourlySolarGHI[h] : 0) * 0.15; // 85% overcast attenuation
      const wind_storm = ((c.hourlyWindMps && c.hourlyWindMps[h] != null) ? c.hourlyWindMps[h] : refWind) * 1.5;
      const ach_h = achBase * (0.75 + 0.065 * wind_storm) * (1 - ervEff);
      const UA_inf_h = (roomVolume * ach_h * rho_air * cp_air) / 3600;
      const UA_aboveGround = UA_aboveGround_base + ((d.nightShutter && ghi_storm < 20) ? UA_glass_night : UA_glass_day);
      const I_vert = ghi_storm * 1.1; // diffuse storm sky

      let sumTIn = 0;
      for (let step = 0; step < 12; step++) {
        const Q_solar = d.windowArea * glassSHGC * I_vert;
        const isEvenMorn = h >= 18 || h <= 7;
        const Q_int = isEvenMorn ? (occupantW + baseEquipLightingW) : (occupantW * 0.3 + 20);
        const hA_stor = m_storage > 0 ? Math.max(10, (m_storage / 100) * 14) : 0;

        const G_total = UA_aboveGround + UA_floor + UA_inf_h + hA_stor;
        const rhsIn = (C_room / dt) * T_in + Q_solar + Q_int + (UA_aboveGround + UA_inf_h) * t_amb + UA_floor * T_ground + hA_stor * T_storage;
        T_in = rhsIn / ((C_room / dt) + G_total);

        let C_stor_eff = C_stor_sens;
        if (isPCM && Math.abs(T_storage - Tm_pcm) <= dTm / 2) {
          C_stor_eff += (m_storage * storageMat.latentHeat) / dTm;
        }
        if (m_storage > 0) {
          T_storage += (hA_stor * (T_in - T_storage) * dt) / Math.max(1000, C_stor_eff);
        } else {
          T_storage = T_in;
        }

        // Thermostatic 72h aux energy crediting storage discharge
        const rhsTh = (C_room / dt) * T_in_th + Q_solar + Q_int + (UA_aboveGround + UA_inf_h) * t_amb + UA_floor * T_ground + hA_stor * T_storage_th;
        const T_in_th_free = rhsTh / ((C_room / dt) + G_total);
        if (T_in_th_free < 18.0) {
          const qAuxW = Math.max(0, ((C_room / dt) + G_total) * (18.0 - T_in_th_free));
          totalAux72KWh += qAuxW * (dt / 3600) / 1000;
          T_in_th = 18.0;
        } else {
          T_in_th = T_in_th_free;
        }
        let C_stor_th_eff = C_stor_sens;
        if (isPCM && Math.abs(T_storage_th - Tm_pcm) <= dTm / 2) {
          C_stor_th_eff += (m_storage * storageMat.latentHeat) / dTm;
        }
        if (m_storage > 0) {
          T_storage_th += (hA_stor * (T_in_th - T_storage_th) * dt) / Math.max(1000, C_stor_th_eff);
        } else {
          T_storage_th = T_in_th;
        }

        sumTIn += T_in;
        if (step === 11) hourlyIndoor72.push(parseFloat((sumTIn / 12).toFixed(1)));
      }
    }

    // Indoor CO2 steady-state concentration (ppm) at altitude (uses true fresh-air achEffective)
    const ventFlowLps = Math.max(0.5, (roomVolume * eng.achEffective * 1000) / 3600);
    const co2SteadyPpm = Math.round(415 + ((d.occupants * 0.005 * 1e6) / ventFlowLps));

    // High-altitude Hypoxia / Oxygen Partial Pressure (DIPAS normobaric threshold)
    const pO2Kpa = parseFloat((P_atm * 0.2095).toFixed(2));
    const o2SeaLevelEquivPct = parseFloat(((P_atm / 101.325) * 20.95).toFixed(1));
    const hypoxiaRisk = pO2Kpa < 12.0 ? 'SEVERE HYPOXIA — O₂ ENRICHMENT REQ.' : pO2Kpa < 15.0 ? 'MODERATE ALTITUDE HYPOXIA' : 'NORMAL O₂';
    const recommendedO2FlowLpm = pO2Kpa < 13.0 ? parseFloat((d.occupants * 2.0).toFixed(1)) : 0.0;

    // Exterior IR signature excess over ambient (°C): Wall + Glazing + Door LWIR contrast
    const hExt = 11.5 + 3.8 * refWind;
    const rSe = 1 / hExt;
    const maxDeltaT = Math.max(0, 18.0 - (c.designWinterTemp || -22));
    const maxSkinIrDeltaC = parseFloat((eng.uValues.wall * rSe * maxDeltaT).toFixed(2));
    const maxGlassIrDeltaC = parseFloat((nightGlassU * rSe * maxDeltaT).toFixed(2));
    const maxDoorIrDeltaC = parseFloat((eng.uValues.door * rSe * maxDeltaT).toFixed(2));
    const peakApertureIrDeltaC = parseFloat(Math.max(maxGlassIrDeltaC, maxDoorIrDeltaC).toFixed(2));
    const irStealthRating = (maxSkinIrDeltaC <= 0.6 && maxGlassIrDeltaC <= 2.0)
      ? 'LOW SIGNATURE'
      : (maxSkinIrDeltaC <= 1.5 && maxGlassIrDeltaC <= 4.0)
        ? 'MODERATE'
        : 'HIGH IR LEAK';

    // Helicopter Mi-17V5 sortie calculation (altitude-derated tactical sling limit, full BoQ deadweight)
    const totalMassKg = Math.round(eng.masses.totalMass || (eng.masses.totalWallMass + m_storage));
    const mi17PayloadKg = eng.mi17PayloadKg || 3000;
    const mi17Sorties = Math.max(1, Math.ceil(totalMassKg / mi17PayloadKg));

    // Modular panel man-packable / mule-packable logistics + PV/LiFePO4 Microgrid sizing
    const moduleArea = 1.2 * d.height;
    const singleWallPanelKg = Math.round((moduleArea * d.wallThickness * eng.materials.wall.density) + 8);
    const singleRoofPanelKg = Math.round((1.2 * (d.width / 2) * d.roofThickness * eng.materials.roof.density) + 10);
    const maxModuleKg = Math.max(singleWallPanelKg, singleRoofPanelKg);
    const packability = maxModuleKg <= 45 ? 'MAN/MULE-PACKABLE' : maxModuleKg <= 85 ? '2-SOLDIER LIFT' : 'CRANE / SLING ONLY';

    // PV + Cold-Derated LiFePO4 Microgrid Sizing for 72h Autonomy (Heating in Cold, Cooling/Dehumid in Warm/Rainy)
    const dailyAuxKWh = base24.summary.totalAuxHeatingKWh;
    const isWarmMode = base24.summary.isWarmClimate;
    const effectiveAux72 = isWarmMode ? Math.max(totalAux72KWh, dailyAuxKWh * 3.0) : totalAux72KWh;
    const pvDerate = Math.max(0.65, 1.0 - Math.max(0, (c.designWinterTemp || 25) - 25) * 0.004) * (elevation > 3000 ? 1.08 : 1.0);
    const ghiDay = Math.max(1.5, c.solarGHI || 5.0);
    const requiredPvKw = parseFloat(((dailyAuxKWh + (eng.ervEnabled ? 0.6 : 0)) / (ghiDay * 0.80 * pvDerate)).toFixed(2));
    const pvMassKg = Math.round(requiredPvKw * 65); // ~65 kg per kWp incl. snow mounting rack
    const battTempDerate = (c.designWinterTemp != null && c.designWinterTemp < -15) ? 0.78 : 0.90;
    const requiredBatteryKWh = parseFloat((effectiveAux72 / (0.85 * battTempDerate)).toFixed(1));
    const batteryMassKg = Math.round((requiredBatteryKWh * 1000) / 115); // LiFePO4 pack ~115 Wh/kg
    const microgridMassKg = pvMassKg + batteryMassKg;
    const totalWithMicrogridKg = totalMassKg + microgridMassKg;
    const sortiesWithMicrogrid = Math.max(1, Math.ceil(totalWithMicrogridKg / mi17PayloadKg));

    // Altitude-derated combustion fuel requirement vs uninsulated reference
    const combustionDerate = Math.max(0.62, Math.min(1.0, Math.pow(P_atm / 101.325, 0.25)));
    const fuelLitersPerDay = parseFloat((dailyAuxKWh / (9.8 * combustionDerate)).toFixed(1));
    const fuelMassKgPerWinter = Math.round(fuelLitersPerDay * 180 * 0.82); // 180 winter days, kerosene 0.82 kg/L
    const fuelSortiesPerWinter = Math.max(1, Math.ceil(fuelMassKgPerWinter / mi17PayloadKg));

    return {
      minIndoor72h: Math.min(...hourlyIndoor72),
      endIndoor72h: hourlyIndoor72[hourlyIndoor72.length - 1],
      hoursAboveComfort15C: hourlyIndoor72.filter(t => t >= 15.0).length,
      hoursAboveSurvival5C: hourlyIndoor72.filter(t => t >= 5.0).length,
      hoursAboveFreeze0C: hourlyIndoor72.filter(t => t >= 0.0).length,
      totalAux72hKWh: parseFloat(totalAux72KWh.toFixed(1)),
      co2SteadyPpm,
      co2Safe: co2SteadyPpm <= 1000,
      pO2Kpa,
      o2SeaLevelEquivPct,
      hypoxiaRisk,
      recommendedO2FlowLpm,
      maxSkinIrDeltaC,
      maxGlassIrDeltaC,
      maxDoorIrDeltaC,
      peakApertureIrDeltaC,
      irStealthRating,
      totalMassKg,
      mi17PayloadKg,
      mi17Sorties,
      modularity: { singleWallPanelKg, singleRoofPanelKg, maxModuleKg, packability },
      microgrid: {
        requiredPvKw,
        pvMassKg,
        requiredBatteryKWh,
        batteryMassKg,
        microgridMassKg,
        totalWithMicrogridKg,
        sortiesWithMicrogrid,
        combustionDerate: parseFloat(combustionDerate.toFixed(2)),
        fuelLitersPerDay,
        fuelMassKgPerWinter,
        fuelSortiesPerWinter
      },
      hourlyIndoor72
    };
  }

  /**
   * IS 875 Part 3 (Wind), IS 875 Part 4 (High-Altitude Snow), & Interior Surface Condensation Check
   */
  evaluateStructuralAndSafety(shelterDesign, climateProfile) {
    const d = shelterDesign;
    const c = climateProfile;
    const eng = window.state.getComputedEngineering(d, c);
    const isHot = eng.climateMode === 'hot-humid' || eng.climateMode === 'hot-arid';
    const isRainy = eng.climateMode === 'rainy';
    const isWarm = isHot || isRainy;

    const elev = c.elevation || 3505;
    const tAmbMin = c.designWinterTemp != null ? c.designWinterTemp : -22;
    const pitch = d.roofPitch != null ? d.roofPitch : 20;

    // IS 875 Part 4: Snow load in high-altitude cold zones; monsoon runoff pitch in hot/rainy zones
    const groundSnowKpa = (!isWarm && elev > 2000) ? parseFloat((0.8 + ((elev - 2000) / 1000) * 1.15).toFixed(2)) : 0.0;
    const muRoof = pitch <= 30 ? 0.8 : Math.max(0.0, 0.8 * ((60 - pitch) / 30));
    const roofSnowLoadKpa = parseFloat((groundSnowKpa * muRoof).toFixed(2));
    const snowSheddingOk = isRainy ? (pitch >= 25) : isHot ? (pitch >= 12) : (pitch >= (elev > 4000 ? 25 : 20));

    // IS 875 Part 3: Ridge / Coastal cyclone gust wind pressure using air density
    const meanWind = c.windSpeed != null ? c.windSpeed : 3.8;
    const designGustMs = parseFloat(Math.max(isWarm ? 44.0 : 39.0, meanWind * 4.5 + (elev > 4000 ? 8.0 : 0)).toFixed(1));
    const windPressureKpa = parseFloat(((0.5 * eng.airDensity * designGustMs * designGustMs) / 1000).toFixed(2));

    // Dynamic indoor psychrometric dew point from ambient RH + occupant metabolic latent moisture (~55 g/hr/person)
    const pAtm = eng.pAtm || (101.325 * Math.pow(1 - (0.0065 * elev) / 288.15, 5.255));
    const tMeanAmb = c.hourlyAmbient && c.hourlyAmbient.length
      ? c.hourlyAmbient.reduce((a, b) => a + b, 0) / c.hourlyAmbient.length
      : tAmbMin;
    const rhMeanAmb = eng.avgRh || 40;
    const eSatAmb = 0.61078 * Math.exp((17.27 * tMeanAmb) / (tMeanAmb + 237.3)); // kPa
    const eAmb = (rhMeanAmb / 100) * eSatAmb;
    const wAmb = (0.62198 * eAmb) / Math.max(1, pAtm - eAmb);
    const roomVol = d.length * d.width * d.height;
    const mDotAir = Math.max(0.005, (roomVol * (eng.achEffective || 0.8) * (eng.airDensity || 0.85)) / 3600);
    const mDotVaporOcc = ((d.occupants || 2) * 0.055) / 3600; // kg/s (ASHRAE/DIPAS metabolic latent)
    const wIn = wAmb + (mDotVaporOcc / mDotAir);
    const eInRaw = Math.max(0.05, (wIn * pAtm) / (0.62198 + wIn));
    const tIndoorRef = isWarm ? 25.0 : 18.0;
    const eSatIndoor = 0.61078 * Math.exp((17.27 * tIndoorRef) / (tIndoorRef + 237.3));
    const eIn = Math.min(eInRaw, 0.90 * eSatIndoor);
    const lnRatio = Math.log(eIn / 0.61078);
    const dewPointC = parseFloat(Math.max(-12.0, Math.min(tIndoorRef - 1.0, (237.3 * lnRatio) / (17.27 - lnRatio))).toFixed(1));

    const tSurfWallMin = isWarm ? 25.0 : parseFloat((18.0 - eng.uValues.wall * 0.13 * (18.0 - tAmbMin)).toFixed(1));
    const nightGlassU = d.nightShutter ? (1 / ((1 / eng.uValues.glass) + 1.2)) : eng.uValues.glass;
    const tSurfGlassMin = isWarm ? 25.0 : parseFloat((18.0 - nightGlassU * 0.13 * (18.0 - tAmbMin)).toFixed(1));
    // Flag condensation OR sub-zero interior frost on wall/glazing surfaces
    const wallCondensationRisk = isWarm ? false : (tSurfWallMin < Math.max(dewPointC, 0.0));
    const glassCondensationRisk = isWarm ? false : (tSurfGlassMin < Math.max(dewPointC, 0.0));
    const permafrostRisk = (!isWarm && elev >= 4200 && d.floorMaterial === 'concrete_slab_ground');

    return {
      isHot,
      isRainy,
      groundSnowKpa,
      roofSnowLoadKpa,
      snowSheddingOk,
      designGustMs,
      windPressureKpa,
      dewPointC,
      tSurfWallMin,
      tSurfGlassMin,
      wallCondensationRisk,
      glassCondensationRisk,
      permafrostRisk
    };
  }

  /**
   * 7-Day Extreme Operational Sequence:
   * Days 1-2: Normal Site Weather | Days 3-5: Peak Blizzard (-4°C, 15% solar) or Heatwave (+3°C) | Days 6-7: Recovery (40% solar)
   */
  run7DayExtremeSequence(shelterDesign, climateProfile) {
    const d = shelterDesign;
    const c = climateProfile;
    const eng = window.state.getComputedEngineering(d, c);
    const isHot = eng.climateMode === 'hot-humid' || eng.climateMode === 'hot-arid';
    const base24 = this.run24HourTransient(d, c, { _isReference: true });
    const drdo = this.runBlizzardAutonomy72h(d, c);

    const dayProfiles = [
      { tempShift: 0, solarScale: 1.0, windScale: 1.0 },
      { tempShift: 0, solarScale: 1.0, windScale: 1.0 },
      { tempShift: isHot ? 3.0 : -4.0, solarScale: isHot ? 1.08 : 0.15, windScale: 1.5 },
      { tempShift: isHot ? 3.5 : -4.5, solarScale: isHot ? 1.10 : 0.15, windScale: 1.6 },
      { tempShift: isHot ? 3.0 : -3.5, solarScale: isHot ? 1.05 : 0.20, windScale: 1.4 },
      { tempShift: isHot ? 1.5 : -2.0, solarScale: isHot ? 1.00 : 0.45, windScale: 1.1 },
      { tempShift: 0, solarScale: 0.85, windScale: 1.0 }
    ];

    let totalAux7dKWh = 0;
    let minIndoor7d = base24.summary.minIndoor;
    let maxIndoor7d = base24.summary.maxIndoor;
    const daily = [];
    const dayLabels = ['Day 1 (Base)', 'Day 2 (Base)', 'Day 3 (Storm)', 'Day 4 (Peak)', 'Day 5 (Storm)', 'Day 6 (Recov)', 'Day 7 (Recov)'];
    for (let idx = 0; idx < dayProfiles.length; idx++) {
      const dp = dayProfiles[idx];
      let simD = base24;
      if (dp.tempShift !== 0 || dp.solarScale !== 1.0) {
        const modClim = {
          ...c,
          hourlyAmbient: c.hourlyAmbient.map(t => t + dp.tempShift),
          hourlySolarGHI: (c.hourlySolarGHI || Array(24).fill(0)).map(g => Math.round(g * dp.solarScale)),
          hourlyWindMps: (c.hourlyWindMps || Array(24).fill(c.windSpeed || 3.8)).map(w => w * dp.windScale)
        };
        simD = this.run24HourTransient(d, modClim, { _isReference: true });
      }
      totalAux7dKWh += simD.summary.totalAuxHeatingKWh;
      minIndoor7d = Math.min(minIndoor7d, simD.summary.minIndoor);
      maxIndoor7d = Math.max(maxIndoor7d, simD.summary.maxIndoor);
      daily.push({
        day: idx + 1,
        label: dayLabels[idx],
        minIndoor: simD.summary.minIndoor,
        maxIndoor: simD.summary.maxIndoor,
        auxKWh: simD.summary.totalAuxHeatingKWh
      });
    }

    const fuel7dLiters = parseFloat((totalAux7dKWh / (9.8 * drdo.microgrid.combustionDerate)).toFixed(1));
    return {
      isHot,
      minIndoor7d,
      maxIndoor7d,
      totalAux7dKWh: parseFloat(totalAux7dKWh.toFixed(1)),
      fuel7dLiters,
      daily
    };
  }

  /**
   * Full-Year 12-Month Seasonal Simulation (using real 2020-2025 NASA POWER monthly records when available)
   */
  runAnnual12MonthSimulation(shelterDesign, climateProfile, annualSiteMonths = null) {
    const d = shelterDesign;
    const c = climateProfile;
    const monthDays = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    const monthLabels = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

    const baseMin = Math.min(...c.hourlyAmbient);
    const baseMax = Math.max(...c.hourlyAmbient);
    const baseSpan = Math.max(4, baseMax - baseMin);
    const baseSolarSumKwh = Math.max(0.5, c.hourlySolarGHI.slice(0, 24).reduce((a, b) => a + b, 0) / 1000);

    const monthly = [];
    let annualAuxKWh = 0;
    let annualSolarKWh = 0;
    let annualBaselineAuxKWh = 0;

    for (let m = 0; m < 12; m++) {
      const mData = annualSiteMonths && annualSiteMonths[m] ? annualSiteMonths[m] : null;
      // Seasonal fallback modulation if external JSON not yet fetched
      const seasonFactor = Math.cos(((m - 0) / 12) * 2 * Math.PI); // +1 Jan, -1 Jul
      const mMin = mData ? mData.meanMinTempC : parseFloat((baseMin + (1 - seasonFactor) * 11.5).toFixed(1));
      const mMax = mData ? mData.meanMaxTempC : parseFloat((mMin + baseSpan + (1 - seasonFactor) * 2.0).toFixed(1));
      const mSolarKwh = mData ? mData.meanSolarKwhM2 : parseFloat((baseSolarSumKwh * (1 + (1 - seasonFactor) * 0.22)).toFixed(2));
      const mWind = mData ? mData.meanWindMs : (c.windSpeed || 3.8);

      // Synthesize diurnal curve matching month's min/max & GHI
      const hourlyAmbient = c.hourlyAmbient.slice(0, 24).map((val, h) => {
        const norm = (val - baseMin) / baseSpan;
        return parseFloat((mMin + norm * (mMax - mMin)).toFixed(1));
      });
      const solarScale = mSolarKwh / baseSolarSumKwh;
      const hourlySolarGHI = c.hourlySolarGHI.slice(0, 24).map(v => Math.round(v * solarScale));

      const monthClim = {
        ...c,
        designWinterTemp: mMin,
        solarGHI: mSolarKwh,
        windSpeed: mWind,
        hourlyAmbient,
        hourlySolarGHI,
        hourlyWindMps: Array(24).fill(mWind)
      };

      const sim = this.run24HourTransient(d, monthClim, { date: new Date(2026, m, 15), _isReference: true });
      const days = monthDays[m];
      const monthAux = sim.summary.totalAuxHeatingKWh * days;
      const monthSol = sim.summary.totalSolarKWh * days;
      const mAvgTemp = (mMin + mMax) / 2;
      const baseDailyAux = Math.max(0, 155 * Math.max(0, 18 - mAvgTemp) / 31);
      const monthBaseAux = baseDailyAux * days;

      annualAuxKWh += monthAux;
      annualSolarKWh += monthSol;
      annualBaselineAuxKWh += monthBaseAux;

      monthly.push({
        month: m + 1,
        label: monthLabels[m],
        meanMinC: mMin,
        meanMaxC: mMax,
        minIndoorC: sim.summary.minIndoor,
        maxIndoorC: sim.summary.maxIndoor,
        auxKWh: Math.round(monthAux),
        solarKWh: Math.round(monthSol),
        comfortHours: sim.summary.comfortHours
      });
    }

    const keroseneSavedLitersYr = Math.max(0, Math.round((annualBaselineAuxKWh - annualAuxKWh) / 9.8));
    const co2AvoidedTonnesYr = parseFloat(((keroseneSavedLitersYr * 2.52) / 1000).toFixed(2));
    const worst = monthly.reduce((acc, cur) => (cur.minIndoorC < acc.minIndoorC ? cur : acc), monthly[0]);

    return {
      source: annualSiteMonths ? 'NASA POWER 2020-2025 Monthly Climatology' : 'Seasonal Diurnal Synthesis',
      annualAuxKWh: Math.round(annualAuxKWh),
      annualSolarKWh: Math.round(annualSolarKWh),
      annualBaselineAuxKWh: Math.round(annualBaselineAuxKWh),
      annualSavingsPct: annualBaselineAuxKWh > 0 ? Math.max(0, Math.round(((annualBaselineAuxKWh - annualAuxKWh) / annualBaselineAuxKWh) * 100)) : 0,
      keroseneSavedLitersYr,
      co2AvoidedTonnesYr,
      worstMonth: worst.label,
      worstMinIndoorC: worst.minIndoorC,
      monthly
    };
  }

  /**
   * Location Build Validity & Shelter Survival Assessment:
   * Evaluates whether the selected location is valid for shelter construction
   * and whether the current shelter will structurally/thermally stay and survive there.
   */
  evaluateLocationBuildValidity(shelterDesign, climateProfile) {
    const d = shelterDesign;
    const c = climateProfile;
    const eng = window.state.getComputedEngineering(d, c);
    const sim24 = this.run24HourTransient(d, c);
    const drdo = this.runBlizzardAutonomy72h(d, c);
    const struct = this.evaluateStructuralAndSafety(d, c);
    const isHot = sim24.summary.isHotClimate;

    const elev = c.elevation || 3505;
    const totalMassKg = drdo.totalMassKg;
    const weightN = Math.max(1, totalMassKg * 9.81);
    const upliftForceN = struct.windPressureKpa * 1000 * eng.grossAreas.roof * 0.70;
    const upliftToWeightRatio = parseFloat((upliftForceN / weightN).toFixed(2));
    const anchoringRequired = upliftToWeightRatio > 0.30 || struct.windPressureKpa >= 0.75;
    const anchorCount = upliftToWeightRatio > 0.8 ? 8 : 6;

    const reasons = [];
    const actions = [];

    if (isHot) {
      // Hot / Hot-Humid Soldier Relief Evaluation (DIPAS WBGT Limits)
      const wbgt = sim24.summary.peakIndoorWBGT;
      const heatFail = wbgt >= 30.0 || sim24.summary.maxIndoor >= 36.0;
      const heatWarn = !heatFail && (wbgt >= 27.5 || sim24.summary.maxIndoor >= 29.0);
      const evapHumidTrap = eng.climateMode === 'hot-humid' && d.coolingSystem === 'evaporative_cooler';
      const rainPitchFail = !struct.snowSheddingOk;

      if (evapHumidTrap) {
        reasons.push(`Evaporative cooler is unsuitable in ${eng.avgRh}% RH humid zone — raises indoor humidity and WBGT (${wbgt}°C).`);
        actions.push('Switch cooling strategy to Solar Desiccant Dehumidifier + DC Inverter Cooling.');
      }
      if (heatFail) {
        reasons.push(`Dangerous soldier heat stress: Peak indoor ${sim24.summary.maxIndoor}°C / WBGT ${wbgt}°C (${sim24.summary.wbgtRiskLevel}).`);
        actions.push('Apply Cool-Roof High-SRI + Solar-Control Glazing + Solar Desiccant/DC Cooling.');
      } else if (heatWarn) {
        reasons.push(`Moderate heat load: Peak indoor ${sim24.summary.maxIndoor}°C / WBGT ${wbgt}°C (Cooling load: ${sim24.summary.totalAuxHeatingKWh} kWh/day).`);
        actions.push('Enable Solar Desiccant Dehumidifier or Cool-Sink Bio-PCM (25°C) for < 26°C soldier relief.');
      }
      if (rainPitchFail) {
        reasons.push(`Roof pitch (${d.roofPitch}°) is too flat for monsoon drainage & hot-air venting.`);
        actions.push('Increase roof pitch to ≥ 15° with double-skin shade overhang.');
      }
      if (anchoringRequired) {
        reasons.push(`Monsoon/cyclone wind uplift ratio is ${upliftToWeightRatio} (${struct.windPressureKpa} kPa gust vs ${(totalMassKg / 1000).toFixed(1)}t mass).`);
        actions.push(`Anchor shelter with ${anchorCount} hurricane tie-down ground bolts.`);
      }
      if (!drdo.co2Safe) {
        reasons.push(`Steady CO₂ reaches ${drdo.co2SteadyPpm} ppm (> 1,000 ppm limit).`);
        actions.push('Ensure ≥ 0.45 ACH fresh-air intake or ERV dehumidification.');
      }

      const siteValidToBuild = !evapHumidTrap;
      const willStayAtLocation = !heatFail && !rainPitchFail && !evapHumidTrap;
      let verdict = 'VALID & SOLDIER RELIEF CONFIRMED';
      let verdictLevel = 'pass';
      if (heatFail || evapHumidTrap) {
        verdict = 'UNSAFE HEAT STRESS AS CONFIGURED';
        verdictLevel = 'fail';
      } else if (anchoringRequired || heatWarn || rainPitchFail || !drdo.co2Safe) {
        verdict = 'CONDITIONAL — ANCHORING / COOLING UPGRADE ADVISED';
        verdictLevel = 'warn';
      }
      if (reasons.length === 0) {
        reasons.push(`Soldier comfort confirmed: Peak ${sim24.summary.maxIndoor}°C, WBGT ${wbgt}°C (${sim24.summary.wbgtRiskLevel}), heat relief ΔT ${sim24.summary.heatReliefDeltaC}°C.`);
      }
      return {
        verdict, verdictLevel, siteValidToBuild, willStayAtLocation, anchoringRequired, anchorCount,
        upliftToWeightRatio,
        elevationZone: eng.climateMode === 'hot-humid' ? 'Hot & Humid Tropical/Coastal Sector' : 'Hot Arid Desert Sector',
        minIndoor24h: sim24.summary.minIndoor,
        maxIndoor24h: sim24.summary.maxIndoor,
        peakIndoorWBGT: wbgt,
        minIndoor72hStorm: drdo.minIndoor72h,
        auxKWh24h: sim24.summary.totalAuxHeatingKWh,
        mi17Sorties: drdo.mi17Sorties,
        reasons, actions
      };
    }

    const wetMasonry = d.wallMaterial === 'plain_concrete' || d.wallMaterial === 'rammed_earth';
    const extremeGlacial = elev >= 4800;
    const heavyLogisticsFail = elev >= 3400 && drdo.mi17Sorties > 4;
    const thermalFail = sim24.summary.minIndoor < -5.0 || sim24.summary.totalAuxHeatingKWh > 60.0;
    const auxRequiredWarn = !thermalFail && sim24.summary.minIndoor < 15.0;
    const condensationFail = struct.wallCondensationRisk;
    const snowPitchFail = !struct.snowSheddingOk;

    if (extremeGlacial && wetMasonry) {
      reasons.push(`Wet masonry (${eng.materials.wall.name}) cannot cure or survive freeze-thaw at ${elev.toLocaleString()}m glacial terrain.`);
      actions.push('Switch to modular PUF Insulated Composite Panel with elevated steel pier foundation.');
    }
    if (heavyLogisticsFail) {
      reasons.push(`Deadweight (${(totalMassKg / 1000).toFixed(1)}t = ${drdo.mi17Sorties} Mi-17V5 sorties) exceeds forward airlift feasibility.`);
      actions.push('Use lightweight PUF composite + Bio-PCM to fit within 1–2 helicopter sorties.');
    }
    if (thermalFail) {
      reasons.push(`Severe cold deficit: 24h passive low reaches ${sim24.summary.minIndoor}°C with excessive ${sim24.summary.totalAuxHeatingKWh} kWh/day heating demand.`);
      actions.push('Run 24h Weather Optimization (PUF ≥ 200mm + Triple Low-E + Bio-PCM/Water mass).');
    } else if (auxRequiredWarn) {
      reasons.push(`24h passive low is ${sim24.summary.minIndoor}°C (requires ${sim24.summary.totalAuxHeatingKWh} kWh/day auxiliary heating to maintain +18°C).`);
      actions.push(`Provide ${sim24.summary.totalAuxHeatingKWh} kWh/day backup heating / LiFePO4 reserve (72h storm: ${drdo.totalAux72hKWh} kWh).`);
    }
    if (condensationFail) {
      reasons.push(`Interior wall surface (${struct.tSurfWallMin}°C) drops below ${struct.dewPointC}°C dynamic dew point — interior frost/mold risk.`);
      actions.push('Increase wall R-value ≥ 3.5 m²·K/W.');
    }
    if (struct.permafrostRisk) {
      reasons.push(`Uninsulated ground slab at ${elev.toLocaleString()}m risks permafrost thaw settlement.`);
      actions.push('Use elevated steel pier foundation with 100mm XPS floor break.');
    }
    if (drdo.pO2Kpa < 12.0) {
      reasons.push(`Barometric O₂ partial pressure is ${drdo.pO2Kpa} kPa (${drdo.o2SeaLevelEquivPct}% sea-level equiv) — severe hypoxia.`);
      actions.push(`Deploy ${drdo.recommendedO2FlowLpm} L/min PSA O₂ enrichment for sleeping quarters.`);
    }
    if (snowPitchFail) {
      reasons.push(`Roof pitch (${d.roofPitch}°) is too flat for ${struct.roofSnowLoadKpa} kPa high-altitude snow load.`);
      actions.push(`Increase roof pitch to ≥ ${elev > 4000 ? 25 : 20}° for snow shedding.`);
    }
    if (anchoringRequired) {
      reasons.push(`Wind uplift/weight ratio is ${upliftToWeightRatio} (${struct.windPressureKpa} kPa gust vs ${(totalMassKg / 1000).toFixed(1)}t deadweight).`);
      actions.push(`Install ${anchorCount} rock-bolt / permafrost screw tie-down anchors so shelter stays fixed.`);
    }
    if (!drdo.co2Safe) {
      reasons.push(`Steady CO₂ reaches ${drdo.co2SteadyPpm} ppm (> 1,000 ppm limit).`);
      actions.push('Add 82% ERV heat-recovery ventilator or maintain ≥ 0.45 ACH.');
    }

    const siteValidToBuild = !(extremeGlacial && wetMasonry) && !heavyLogisticsFail;
    const willStayAtLocation = siteValidToBuild && !snowPitchFail && !thermalFail;

    let verdict = 'VALID & WILL SURVIVE';
    let verdictLevel = 'pass';
    if (!siteValidToBuild || thermalFail) {
      verdict = 'NOT VALID / UNSAFE AS CONFIGURED';
      verdictLevel = 'fail';
    } else if (anchoringRequired || condensationFail || snowPitchFail || !drdo.co2Safe || elev > 4200) {
      verdict = 'CONDITIONAL — ANCHORING / UPGRADE ADVISED';
      verdictLevel = 'warn';
    }

    if (reasons.length === 0) {
      reasons.push(`All thermal (${sim24.summary.minIndoor}°C min), snow (${struct.roofSnowLoadKpa} kPa), wind (${struct.windPressureKpa} kPa), and airlift (${drdo.mi17Sorties} sortie) checks pass.`);
    }

    return {
      verdict,
      verdictLevel,
      siteValidToBuild,
      willStayAtLocation,
      anchoringRequired,
      anchorCount,
      upliftToWeightRatio,
      elevationZone: elev >= 4800 ? 'Extreme Glacial Sector (>4,800m)' : elev >= 3500 ? 'High-Altitude Cold Arid (3,500–4,800m)' : 'Mountain Valley (<3,500m)',
      minIndoor24h: sim24.summary.minIndoor,
      maxIndoor24h: sim24.summary.maxIndoor,
      minIndoor72hStorm: drdo.minIndoor72h,
      auxKWh24h: sim24.summary.totalAuxHeatingKWh,
      mi17Sorties: drdo.mi17Sorties,
      reasons,
      actions
    };
  }
}

// Global instance
window.thermalEngine = new ThermalEngine();
