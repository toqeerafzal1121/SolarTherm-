const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');

const PORT = process.env.PORT || 3002;
const PUBLIC_DIR = __dirname;
const OLLAMA_HOST = process.env.OLLAMA_HOST || '127.0.0.1';
const OLLAMA_PORT = parseInt(process.env.OLLAMA_PORT || '11434', 10);
const DEFAULT_LLM_MODEL = process.env.SOLARTHERM_LLM_MODEL || 'qwen3.5:4b';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf'
};

// In-memory IoT telemetry state from shelter sensors
let telemetryState = {
  deviceId: 'SOLARTHERM-NODE-01',
  connected: true,
  lastUpdated: new Date().toISOString(),
  indoorTemp: 18.4,    // °C
  outdoorTemp: -21.8,  // °C
  solarGHI: 580,       // W/m²
  humidity: 34,        // %
  pressure: 66.5,      // kPa (Leh 3,505m)
  airQualityPPM: 412,  // CO2 ppm
  storageTemp: 19.6    // °C
};

const server = http.createServer((req, res) => {
  // CORS Headers for multi-device & IoT support
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    return res.end();
  }

  const parsedUrl = new URL(req.url, `http://${req.headers.host}`);
  let pathname = decodeURIComponent(parsedUrl.pathname);

  // 1. API Endpoint: Telemetry Data
  if (pathname === '/api/telemetry') {
    if (req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(telemetryState));
    } else if (req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        try {
          const parsed = JSON.parse(body);
          telemetryState = {
            ...telemetryState,
            ...parsed,
            lastUpdated: new Date().toISOString(),
            connected: true
          };
          res.writeHead(200, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ status: 'success', telemetry: telemetryState }));
        } catch (e) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ error: 'Invalid JSON' }));
        }
      });
      return;
    }
  }

  // 2. API Endpoint: Device Info & Status
  if (pathname === '/api/device') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({
      system: 'SOLARTHERM High-Altitude Field Node',
      version: '2.0.0',
      connectedDevices: [
        { id: 'SHT31-TEMP-HUMIDITY', type: 'I2C Temperature & Humidity Sensor', status: 'ACTIVE' },
        { id: 'DS18B20-ARRAY', type: '1-Wire PCM Thermal Storage Probes', status: 'ACTIVE' },
        { id: 'PYR-PYRANOMETER', type: 'Solar Irradiance Flux Sensor', status: 'ACTIVE' }
      ],
      network: getLocalIPs()
    }));
  }

  // 2b. API Endpoint: Verified NASA POWER 6-Year Dataset & ML Weather Summary
  if (pathname === '/api/weather-ml' && req.method === 'GET') {
    const summaryFile = path.join(PUBLIC_DIR, 'data', 'ladakh_ml_climate_summary.json');
    fs.readFile(summaryFile, 'utf8', (err, raw) => {
      if (err) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: 'ML weather summary not generated yet. Run python ml/train_weather_model.py' }));
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(raw);
    });
    return;
  }

  // 2b-annual. API Endpoint: 12-Month NASA POWER Climatology per site
  if (pathname === '/api/weather-annual' && req.method === 'GET') {
    const annualFile = path.join(PUBLIC_DIR, 'data', 'ladakh_annual_climatology.json');
    fs.readFile(annualFile, 'utf8', (err, raw) => {
      if (err) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: 'Annual climatology not generated yet.' }));
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(raw);
    });
    return;
  }

  // 2b-live. API Endpoint: Live ML Weather Inference for arbitrary lat/lon/elevation
  if (pathname === '/api/weather-ml/predict' && req.method === 'POST') {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      try {
        const parsed = JSON.parse(body || '{}');
        const py = spawn('python', [path.join(PUBLIC_DIR, 'ml', 'predict_weather.py')]);
        let out = '';
        let errOut = '';
        const timer = setTimeout(() => {
          py.kill();
        }, 8000);
        py.stdout.on('data', d => { out += d.toString(); });
        py.stderr.on('data', d => { errOut += d.toString(); });
        py.on('close', (code) => {
          clearTimeout(timer);
          if (code !== 0 || !out.trim()) {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify({ error: errOut || 'ML inference failed' }));
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          return res.end(out.trim());
        });
        py.stdin.write(JSON.stringify(parsed));
        py.stdin.end();
      } catch (e) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: 'Invalid JSON' }));
      }
    });
    return;
  }

  // 2c. API Endpoint: Local Air-Gapped Ollama LLM Status
  if (pathname === '/api/ai-status' && req.method === 'GET') {
    queryOllama('GET', '/api/tags', null, 2000)
      .then((tags) => {
        const models = (tags && Array.isArray(tags.models)) ? tags.models.map(m => m.name) : [];
        const activeModel = pickPreferredModel(models);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          ollamaConnected: true,
          activeModel,
          availableModels: models,
          endpoint: `http://${OLLAMA_HOST}:${OLLAMA_PORT}`
        }));
      })
      .catch((err) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          ollamaConnected: false,
          activeModel: null,
          availableModels: [],
          reason: err.message
        }));
      });
    return;
  }

  // 2d. API Endpoint: Grounded Local LLM Chat (Physics + Weather + DRDO Standards RAG)
  if (pathname === '/api/ai-chat' && req.method === 'POST') {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', async () => {
      try {
        const payload = JSON.parse(body || '{}');
        const userMessage = String(payload.message || '').trim();
        if (!userMessage) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ error: 'Message is required' }));
        }

        const tags = await queryOllama('GET', '/api/tags', null, 1800).catch(() => null);
        const models = (tags && Array.isArray(tags.models)) ? tags.models.map(m => m.name) : [];
        const chosenModel = payload.model || pickPreferredModel(models);
        if (!chosenModel) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({
            source: 'offline-physics',
            reply: null,
            reason: 'No local Ollama model available; using deterministic physics engine.'
          }));
        }

        const mlSummary = loadWeatherMLSummary();
        const systemPrompt = buildGroundedSystemPrompt(payload.context || {}, mlSummary);
        const historyMsgs = Array.isArray(payload.history)
          ? payload.history.slice(-6).map(m => ({
              role: m.role === 'agent' ? 'assistant' : 'user',
              content: String(m.text || '').slice(0, 1200)
            }))
          : [];

        const ollamaResp = await queryOllama('POST', '/api/chat', {
          model: chosenModel,
          stream: false,
          think: false,
          options: { temperature: 0.2, top_p: 0.9, num_predict: 600 },
          messages: [
            { role: 'system', content: systemPrompt },
            ...historyMsgs,
            { role: 'user', content: userMessage }
          ]
        }, 45000);

        const reply = ollamaResp && ollamaResp.message ? ollamaResp.message.content : null;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({
          source: reply ? 'ollama' : 'offline-physics',
          model: chosenModel,
          reply
        }));
      } catch (e) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({
          source: 'offline-physics',
          reply: null,
          reason: e.message
        }));
      }
    });
    return;
  }

  // 3. Static Files
  if (pathname === '/') {
    pathname = '/index.html';
  }

  const safePath = path.normalize(path.join(PUBLIC_DIR, pathname));

  // Security check: ensure path is within PUBLIC_DIR
  if (!safePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403, { 'Content-Type': 'text/plain' });
    return res.end('403 Forbidden');
  }

  fs.stat(safePath, (err, stats) => {
    if (err || !stats.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      return res.end(`404 Not Found: ${pathname}`);
    }

    const ext = path.extname(safePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';

    res.writeHead(200, {
      'Content-Type': contentType,
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff'
    });

    fs.createReadStream(safePath).pipe(res);
  });
});

function pickPreferredModel(models) {
  if (!models || !models.length) return null;
  if (process.env.SOLARTHERM_LLM_MODEL && models.includes(process.env.SOLARTHERM_LLM_MODEL)) {
    return process.env.SOLARTHERM_LLM_MODEL;
  }
  const drdoCustom = models.find(m => m.toLowerCase().startsWith('solartherm-drdo'));
  if (drdoCustom) return drdoCustom;
  if (models.includes(DEFAULT_LLM_MODEL)) return DEFAULT_LLM_MODEL;
  const preferred = ['qwen3.5', 'qwen2.5', 'llama3.1', 'llama3.2', 'mistral', 'gemma2', 'phi3'];
  for (const prefix of preferred) {
    const match = models.find(m => m.toLowerCase().startsWith(prefix));
    if (match) return match;
  }
  return models[0];
}

function queryOllama(method, apiPath, bodyObj, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const data = bodyObj ? JSON.stringify(bodyObj) : null;
    const req = http.request({
      hostname: OLLAMA_HOST,
      port: OLLAMA_PORT,
      path: apiPath,
      method,
      timeout: timeoutMs,
      headers: data ? {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(data)
      } : {}
    }, (res) => {
      let raw = '';
      res.on('data', chunk => { raw += chunk; });
      res.on('end', () => {
        if (res.statusCode < 200 || res.statusCode >= 300) {
          return reject(new Error(`Ollama HTTP ${res.statusCode}`));
        }
        try {
          resolve(JSON.parse(raw));
        } catch (err) {
          reject(err);
        }
      });
    });
    req.on('timeout', () => {
      req.destroy(new Error('Ollama request timed out'));
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

function loadWeatherMLSummary() {
  try {
    const file = path.join(PUBLIC_DIR, 'data', 'ladakh_ml_climate_summary.json');
    if (fs.existsSync(file)) {
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    }
  } catch (e) { /* ignore */ }
  return null;
}

function buildGroundedSystemPrompt(context, mlSummary) {
  const siteId = context?.climate?.id;
  const siteML = (mlSummary && mlSummary.sites && siteId && mlSummary.sites[siteId]) ? mlSummary.sites[siteId] : null;
  return [
    'You are SOLARTHERM AI, an engineering & DRDO high-altitude cold-climate shelter advisor.',
    'STRICT GROUNDING RULES:',
    '1. Never invent weather numbers, R-values, or simulation outputs. Only cite values present in LIVE_CONTEXT or STANDARDS_RAG below.',
    '2. If simulationResults is null, explicitly tell the user to run the 24-hour transient simulation first before quoting indoor temperatures.',
    '3. Keep answers concise, engineering-focused, and structured with clear units (°C, W/m²·K, kWh/day, kg, kPa).',
    '',
    'STANDARDS_RAG (High-Altitude Defense Shelter Criteria):',
    '- Comfort threshold: >= 15°C indoor; Survivability floor: >= 5°C; Recommended wall R >= 3.5 m²·K/W (U <= 0.28 W/m²·K).',
    '- Mi-17V5 helicopter sling limit: ~3,500–4,000 kg per sortie; Chinook CH-47F internal/sling: ~10,000 kg.',
    '- Troop ventilation & hypoxia (DIPAS): Do not seal below 0.30 ACH without ERV; CO2 must stay < 1000 ppm; kerosene heaters carry CO risk at > 3,500 m.',
    '- Structural standards: IS 875 Part 3 (mountain ridge wind load), IS 875 Part 4 (high-altitude snow load; roof pitch >= 25-30 deg recommended).',
    '- Thermal stealth (IR): Keep exterior skin delta above ambient as low as possible via high-R external insulation.',
    '- Hot & Humid Soldier Relief (DIPAS WBGT): Keep indoor WBGT < 27.5°C SAFE (< 30°C limit). Use Cool-Roof High-SRI (0.85–0.90), Low-SHGC louvers (0.24), Bio-PCM 25°C heat sink, and Solar Desiccant Dehumidifier + DC Cooling in humid zones (RH >= 55%). Never recommend evaporative coolers in > 60% RH humid sectors.',
    '- When asked about 24-hour weather optimization or whether a shelter will survive/stay or is valid to build at a location, cite `locationBuildValidity` (verdict, willStayAtLocation, anchoringRequired, upliftToWeightRatio, reasons) and `weather24hOptimization` directly.',
    '',
    'LIVE_CONTEXT:',
    JSON.stringify(context, null, 2),
    siteML ? `\nNASA_POWER_ML_6YR_SUMMARY (${siteId}):\n${JSON.stringify(siteML, null, 2)}` : ''
  ].join('\n');
}

function getLocalIPs() {
  const interfaces = os.networkInterfaces();
  const ips = [];
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name]) {
      if (iface.family === 'IPv4' && !iface.internal) {
        ips.push(iface.address);
      }
    }
  }
  return ips;
}

function startServer(port) {
  server.listen(port, '0.0.0.0', () => {
    const ips = getLocalIPs();
    console.log(`[SOLARTHERM v2.0 Server] Listening on all network interfaces.`);
    console.log(`  Local:   http://localhost:${port}/`);
    ips.forEach(ip => {
      console.log(`  Network: http://${ip}:${port}/ (Accessible from other devices on Wi-Fi)`);
    });
  }).on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.log(`Port ${port} in use, trying ${port + 1}...`);
      startServer(port + 1);
    } else {
      console.error('Server error:', err);
    }
  });
}

startServer(PORT);
