require('dotenv').config();

const express = require('express');
const http = require('http');
const https = require('https');
const path = require('path');

const app = express();

const PORT = Number(process.env.PORT) || 3000;
const BLYNK_BASE_URL = (process.env.BLYNK_BASE_URL || 'https://blynk.cloud').trim().replace(/\/+$/, '');
const BLYNK_AUTH_TOKEN = (process.env.BLYNK_AUTH_TOKEN || '').trim();
const BLYNK_MOISTURE_PIN = (process.env.BLYNK_MOISTURE_PIN || 'v0').trim();
const BLYNK_LIGHT_PIN = (process.env.BLYNK_LIGHT_PIN || 'v1').trim();
const BLYNK_TIMEOUT_MS = Number(process.env.BLYNK_TIMEOUT_MS) || 8000;

const PLACEHOLDER_TOKENS = new Set([
  '',
  'isi_token_blynk_anda_di_sini',
  'your_blynk_auth_token_here',
  'your_token_here',
]);

const PUBLIC_FILES = new Set([
  '/index.html',
  '/app.js',
  '/styles.css',
  '/manifest.json',
  '/service-worker.js',
]);

function isTokenConfigured(token) {
  return Boolean(token) && !PLACEHOLDER_TOKENS.has(token.toLowerCase());
}

/**
 * Mengambil respons teks dari URL HTTP/HTTPS dengan batas waktu tertentu
 * tanpa menyertakan token pada pesan error.
 */
function requestText(targetUrl, timeoutMs) {
  return new Promise((resolve, reject) => {
    let parsedUrl;
    try {
      parsedUrl = new URL(targetUrl);
    } catch (_err) {
      reject(Object.assign(new Error('Konfigurasi BLYNK_BASE_URL tidak valid.'), { code: 'INVALID_URL' }));
      return;
    }

    const client = parsedUrl.protocol === 'https:' ? https : http;
    const req = client.get(parsedUrl, { timeout: timeoutMs }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8');
        if (res.statusCode >= 200 && res.statusCode < 300) {
          resolve(body);
          return;
        }
        const safeErr = new Error(`Blynk API mengembalikan status HTTP ${res.statusCode}.`);
        safeErr.code = 'BLYNK_HTTP_ERROR';
        safeErr.statusCode = res.statusCode;
        safeErr.body = body.slice(0, 200);
        reject(safeErr);
      });
    });

    req.on('timeout', () => {
      req.destroy(Object.assign(new Error('Permintaan ke Blynk Cloud melewati batas waktu.'), { code: 'ETIMEDOUT' }));
    });

    req.on('error', (err) => {
      const safeErr = new Error(err.message || 'Gagal menghubungi Blynk Cloud.');
      safeErr.code = err.code || 'NETWORK_ERROR';
      reject(safeErr);
    });
  });
}

function buildBlynkUrl(endpointPath, extraParams = []) {
  const base = `${BLYNK_BASE_URL}/external/api/${endpointPath}?token=${encodeURIComponent(BLYNK_AUTH_TOKEN)}`;
  if (extraParams.length === 0) return base;
  // Blynk /external/api/get menggunakan ?token=...&v0&v1 tanpa '=' pada nama pin.
  const pinQuery = extraParams.map((p) => encodeURIComponent(p)).join('&');
  return `${base}&${pinQuery}`;
}

function extractPinNumber(payload, pinName) {
  if (!payload || typeof payload !== 'object') return null;
  const candidates = [pinName, pinName.toLowerCase(), pinName.toUpperCase()];
  for (const key of candidates) {
    if (Object.prototype.hasOwnProperty.call(payload, key)) {
      const raw = payload[key];
      if (raw === null || raw === undefined || raw === '') return null;
      const num = Number(raw);
      return Number.isFinite(num) ? num : null;
    }
  }
  return null;
}

function parseBooleanFlag(text) {
  const normalized = String(text || '').trim().toLowerCase();
  if (normalized === 'true') return true;
  if (normalized === 'false') return false;
  return null;
}

function mapBlynkErrorMessage(err) {
  if (err.code === 'ETIMEDOUT') {
    return 'Koneksi ke Blynk Cloud timeout. Periksa jaringan server.';
  }
  if (err.statusCode === 400 || err.statusCode === 401) {
    return 'Auth Token atau konfigurasi datastream Blynk ditolak (HTTP 400/401). Periksa .env.';
  }
  if (err.code === 'INVALID_URL') {
    return err.message;
  }
  return 'Gagal mengambil data sensor dari Blynk Cloud.';
}

app.disable('x-powered-by');

app.get('/api/health', (_req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({
    ok: true,
    configured: isTokenConfigured(BLYNK_AUTH_TOKEN),
    timestamp: new Date().toISOString(),
  });
});

app.get('/api/latest', async (_req, res) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  const now = new Date().toISOString();

  if (!isTokenConfigured(BLYNK_AUTH_TOKEN)) {
    res.status(503).json({
      error: 'BLYNK_NOT_CONFIGURED',
      message: 'BLYNK_AUTH_TOKEN belum diatur di file .env backend.',
      connected: false,
      deviceOnline: false,
      source: 'blynk',
      status: 'unconfigured',
      timestamp: now,
    });
    return;
  }

  const getUrl = buildBlynkUrl('get', [BLYNK_MOISTURE_PIN, BLYNK_LIGHT_PIN]);
  const hwUrl = buildBlynkUrl('isHardwareConnected');

  const [sensorResult, hardwareResult] = await Promise.allSettled([
    requestText(getUrl, BLYNK_TIMEOUT_MS),
    requestText(hwUrl, BLYNK_TIMEOUT_MS),
  ]);

  if (sensorResult.status === 'rejected') {
    const err = sensorResult.reason;
    const httpStatus = err.code === 'ETIMEDOUT' ? 504 : 502;
    console.error(`[API /api/latest] Error: ${err.code || 'UNKNOWN'} - ${err.message}`);
    res.status(httpStatus).json({
      error: 'BLYNK_FETCH_FAILED',
      message: mapBlynkErrorMessage(err),
      connected: false,
      deviceOnline: false,
      source: 'blynk',
      status: 'error',
      timestamp: now,
    });
    return;
  }

  let parsedPayload;
  try {
    parsedPayload = JSON.parse(sensorResult.value);
  } catch (_err) {
    res.status(502).json({
      error: 'INVALID_BLYNK_RESPONSE',
      message: 'Respons dari Blynk Cloud bukan format JSON yang valid.',
      connected: false,
      deviceOnline: false,
      source: 'blynk',
      status: 'error',
      timestamp: now,
    });
    return;
  }

  // Nilai FC-28 (V0) dipertahankan sebagai ADC mentah sebelum ada data kalibrasi.
  const moisture = extractPinNumber(parsedPayload, BLYNK_MOISTURE_PIN);
  const light = extractPinNumber(parsedPayload, BLYNK_LIGHT_PIN);

  if (moisture === null || light === null) {
    res.status(502).json({
      error: 'INVALID_SENSOR_PAYLOAD',
      message: `Datastream ${BLYNK_MOISTURE_PIN.toUpperCase()} atau ${BLYNK_LIGHT_PIN.toUpperCase()} tidak tersedia atau bukan angka.`,
      connected: false,
      deviceOnline: false,
      source: 'blynk',
      status: 'error',
      timestamp: now,
    });
    return;
  }

  const hardwareFlag = hardwareResult.status === 'fulfilled'
    ? parseBooleanFlag(hardwareResult.value)
    : null;
  const deviceOnline = hardwareFlag === true;

  res.json({
    moisture,
    light,
    timestamp: now,
    connected: true,
    deviceOnline,
    source: 'blynk',
    status: deviceOnline ? 'online' : 'device_offline',
    message: deviceOnline
      ? 'Terhubung ke Blynk IoT (ESP32 online).'
      : 'Blynk terhubung, namun ESP32 sedang offline (menampilkan data terakhir).',
  });
});

// Sajikan hanya aset publik PWA agar file konfigurasi (.env, server.js) tidak terekspos.
app.get('/', (_req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

app.use('/icons', express.static(path.join(__dirname, 'icons')));

app.use((req, res, next) => {
  if (req.method === 'GET' && PUBLIC_FILES.has(req.path)) {
    res.sendFile(path.join(__dirname, req.path.slice(1)));
    return;
  }
  next();
});

app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'NOT_FOUND', message: 'Endpoint API tidak ditemukan.' });
});

app.listen(PORT, () => {
  const tokenStatus = isTokenConfigured(BLYNK_AUTH_TOKEN)
    ? 'terkonfigurasi'
    : 'BELUM DIKONFIGURASI (isi BLYNK_AUTH_TOKEN di .env)';
  console.log(`Digital Agriculture PWA berjalan di http://localhost:${PORT}`);
  console.log(`Blynk Base URL: ${BLYNK_BASE_URL} | Auth Token: ${tokenStatus}`);
});
