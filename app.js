// Konfigurasi frontend: default menggunakan backend /api/latest (mode real-time Blynk).
// Mode simulasi tetap dapat diaktifkan melalui tombol mode di header untuk uji tanpa ESP32.
const CONFIG = {
  DEFAULT_DEMO_MODE: false,
  API_URL: '/api/latest',
  REFRESH_MS: 5000,
  MAX_HISTORY: 20,
  STORAGE_KEY_MODE: 'agri_demo_mode',
};

const $ = (id) => document.getElementById(id);

function loadInitialMode() {
  try {
    const saved = localStorage.getItem(CONFIG.STORAGE_KEY_MODE);
    if (saved === 'true') return true;
    if (saved === 'false') return false;
  } catch (_err) {
    // Abaikan jika localStorage tidak tersedia.
  }
  return CONFIG.DEFAULT_DEMO_MODE;
}

function saveMode(demoMode) {
  try {
    localStorage.setItem(CONFIG.STORAGE_KEY_MODE, String(demoMode));
  } catch (_err) {
    // Abaikan jika localStorage tidak tersedia.
  }
}

let historyData = [];
let current = { moisture: null, light: null, timestamp: null };
let state = {
  demoMode: loadInitialMode(),
  connectionStatus: 'connecting',
  connectionLabel: 'Menghubungkan ke backend...',
  connectionDetail: 'Mengambil pembacaan sensor FC-28 dan BH1750 dari Blynk IoT.',
  isFetching: false,
};

function timeLabel(value) {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function lastUpdateLabel(value) {
  if (!value) return 'Belum ada data';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('id-ID', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function formatNumber(value) {
  if (value === null || value === undefined || Number.isNaN(Number(value))) return '—';
  return Number(value).toLocaleString('id-ID', { maximumFractionDigits: 1 });
}

function applyConnectionBanner() {
  const banner = $('status-banner');
  const dot = $('connection-dot');
  const chip = $('mode-chip');
  const statusClassMap = {
    online: '',
    connecting: '',
    device_offline: 'is-warning',
    simulation: 'is-simulation',
    unconfigured: 'is-error',
    error: 'is-error',
  };

  const cls = statusClassMap[state.connectionStatus] || '';
  banner.className = cls ? `status-banner ${cls}` : 'status-banner';
  dot.className = cls ? `status-dot ${cls}` : 'status-dot';
  $('connection-label').textContent = state.connectionLabel;
  $('connection-detail').textContent = state.connectionDetail;

  chip.className = state.demoMode ? 'mode-chip simulation' : 'mode-chip';
  chip.textContent = state.demoMode ? '● MODE SIMULASI' : '● MODE REAL-TIME';
}

function render() {
  const hasReading = current.moisture !== null && current.light !== null;

  $('soil-value').textContent = formatNumber(current.moisture);
  $('light-value').textContent = formatNumber(current.light);
  $('soil-unit').textContent = 'ADC';
  $('soil-status').textContent = hasReading ? 'Nilai mentah FC-28' : 'Menunggu data';

  if (!hasReading) {
    $('light-status').textContent = 'Menunggu data';
    $('soil-bar').style.width = '0%';
    $('light-bar').style.width = '0%';
  } else {
    $('light-status').textContent =
      current.light < 100
        ? 'Cahaya rendah'
        : current.light < 10000
          ? 'Cahaya terukur'
          : 'Cahaya tinggi';
    $('soil-bar').style.width = `${Math.max(0, Math.min(100, (current.moisture / 4095) * 100))}%`;
    $('light-bar').style.width = `${Math.max(0, Math.min(100, (current.light / 20000) * 100))}%`;
  }

  $('last-update').textContent = lastUpdateLabel(current.timestamp);
  $('d-soil').textContent = formatNumber(current.moisture);
  $('d-light').textContent = formatNumber(current.light);
  $('d-info-text').textContent = hasReading
    ? `Pembacaan FC-28 saat ini ${formatNumber(current.moisture)} ADC dan BH1750 ${formatNumber(current.light)} lux.`
    : 'Menunggu pembacaan sensor FC-28 dan BH1750 dari sumber data.';
  $('rec-light-text').textContent = !hasReading
    ? 'Data intensitas cahaya belum tersedia. Pastikan koneksi sensor aktif atau gunakan mode simulasi untuk pengujian.'
    : current.light < 100
      ? 'Pembacaan cahaya tergolong rendah pada posisi sensor saat ini. Pastikan sensor tidak tertutup dan bandingkan dengan kondisi luar.'
      : 'Sensor sedang merekam intensitas cahaya. Bandingkan nilai lux pada waktu dan posisi sensor yang konsisten serta sesuaikan dengan kebutuhan tanaman.';

  $('interval-label').textContent = `${CONFIG.REFRESH_MS / 1000} detik (${state.demoMode ? 'mode simulasi' : 'mode real-time'})`;
  $('source-label').textContent = state.demoMode ? 'Data simulasi lokal' : 'ESP32 melalui Blynk IoT';
  $('d-data').textContent = state.demoMode ? 'Nilai sensor simulasi' : 'Nilai sensor aktual';

  applyConnectionBanner();
  renderTable();
  drawChart('soil-chart', 'moisture', '#3b91c9');
  drawChart('light-chart', 'light', '#d99b32');
}

function renderTable() {
  $('history-body').innerHTML =
    historyData
      .slice()
      .reverse()
      .map(
        (d) =>
          `<tr><td>${timeLabel(d.timestamp)}</td><td>${formatNumber(d.moisture)}</td><td>${formatNumber(d.light)}</td><td>${d.source}</td></tr>`
      )
      .join('') || '<tr><td colspan="4">Belum ada riwayat</td></tr>';
}

function drawChart(id, key, color) {
  const canvas = $(id);
  const ctx = canvas.getContext('2d');
  const w = canvas.clientWidth;
  const h = 180;
  const dpr = window.devicePixelRatio || 1;
  canvas.width = w * dpr;
  canvas.height = h * dpr;
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, w, h);

  const vals = historyData.map((x) => Number(x[key]));
  if (!vals.length) return;

  const min = Math.min(...vals);
  const max = Math.max(...vals);
  const range = max - min || 1;
  const pad = 16;

  ctx.strokeStyle = '#edf1ee';
  ctx.lineWidth = 1;
  for (let i = 0; i < 4; i++) {
    const y = pad + (i * (h - 2 * pad)) / 3;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
    ctx.stroke();
  }

  ctx.strokeStyle = color;
  ctx.lineWidth = 2.5;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  vals.forEach((v, i) => {
    const x = pad + (w - 2 * pad) * (vals.length === 1 ? 0 : i / (vals.length - 1));
    const y = h - pad - ((v - min) / range) * (h - 2 * pad);
    if (i) ctx.lineTo(x, y);
    else ctx.moveTo(x, y);
  });
  ctx.stroke();
}

async function refresh() {
  if (state.isFetching) return;
  state.isFetching = true;

  try {
    if (state.demoMode) {
      const baseMoisture = current.moisture ?? 2180;
      const baseLight = current.light ?? 1240;
      current = {
        moisture: Math.max(500, Math.min(3900, baseMoisture + Math.round((Math.random() - 0.5) * 180))),
        light: Math.max(0, Math.round(baseLight + (Math.random() - 0.5) * 350)),
        timestamp: new Date().toISOString(),
      };
      state.connectionStatus = 'simulation';
      state.connectionLabel = 'Mode simulasi aktif';
      state.connectionDetail = 'Menampilkan data contoh lokal. Klik chip MODE SIMULASI untuk beralih ke data ESP32 (Blynk).';
      historyData.push({ ...current, source: 'Simulasi' });
      historyData = historyData.slice(-CONFIG.MAX_HISTORY);
      render();
      return;
    }

    const response = await fetch(CONFIG.API_URL, { cache: 'no-store' });
    let payload = null;
    try {
      payload = await response.json();
    } catch (_err) {
      payload = null;
    }

    if (!response.ok) {
      const isUnconfigured = payload && payload.status === 'unconfigured';
      state.connectionStatus = isUnconfigured ? 'unconfigured' : 'error';
      state.connectionLabel = isUnconfigured
        ? 'Auth Token Blynk belum dikonfigurasi'
        : 'Gagal terhubung ke Blynk / Backend';
      state.connectionDetail =
        (payload && payload.message) || `Backend mengembalikan status HTTP ${response.status}.`;
      render();
      return;
    }

    const moisture = Number(payload && payload.moisture);
    const light = Number(payload && payload.light);
    if (!Number.isFinite(moisture) || !Number.isFinite(light)) {
      state.connectionStatus = 'error';
      state.connectionLabel = 'Format data sensor tidak valid';
      state.connectionDetail = 'Respons /api/latest tidak mengandung angka moisture dan light yang valid.';
      render();
      return;
    }

    current = {
      moisture,
      light,
      timestamp: (payload && payload.timestamp) || new Date().toISOString(),
    };

    const isDeviceOnline = Boolean(payload && payload.deviceOnline);
    state.connectionStatus = isDeviceOnline ? 'online' : 'device_offline';
    state.connectionLabel = isDeviceOnline
      ? 'Terhubung ke Blynk IoT (ESP32 Online)'
      : 'Blynk Terhubung · ESP32 Offline';
    state.connectionDetail =
      (payload && payload.message) ||
      (isDeviceOnline
        ? 'Data V0 (FC-28) dan V1 (BH1750) diterima real-time melalui backend.'
        : 'Menampilkan pembacaan terakhir dari Blynk Cloud.');

    historyData.push({
      ...current,
      source: isDeviceOnline ? 'Blynk (Online)' : 'Blynk (Offline)',
    });
    historyData = historyData.slice(-CONFIG.MAX_HISTORY);
    render();
  } catch (err) {
    state.connectionStatus = 'error';
    state.connectionLabel = 'Backend API tidak dapat dijangkau';
    state.connectionDetail = `Gagal mengambil data dari ${CONFIG.API_URL}: ${err.message}. Pastikan server backend berjalan.`;
    render();
  } finally {
    state.isFetching = false;
  }
}

document.querySelectorAll('.nav-item').forEach((btn) =>
  btn.addEventListener('click', () => {
    document.querySelectorAll('.nav-item').forEach((x) => x.classList.toggle('active', x === btn));
    document.querySelectorAll('.page').forEach((x) => x.classList.toggle('active', x.id === `page-${btn.dataset.page}`));
    const titles = {
      dashboard: 'Dashboard Sensor',
      history: 'Grafik & Riwayat',
      dikw: 'Analisis DIKW',
      recommendation: 'Rekomendasi Kondisi Tanaman',
    };
    $('page-title').textContent = titles[btn.dataset.page];
    render();
  })
);

$('mode-chip').addEventListener('click', () => {
  state.demoMode = !state.demoMode;
  saveMode(state.demoMode);
  if (!state.demoMode) {
    state.connectionStatus = 'connecting';
    state.connectionLabel = 'Menghubungkan ke backend...';
    state.connectionDetail = 'Mengambil pembacaan sensor FC-28 dan BH1750 dari Blynk IoT.';
  }
  render();
  refresh();
});

$('refresh-btn').addEventListener('click', () => refresh());
$('clear-history').addEventListener('click', () => {
  historyData = [];
  render();
});

render();
refresh();
setInterval(() => refresh(), CONFIG.REFRESH_MS);
window.addEventListener('resize', () => {
  drawChart('soil-chart', 'moisture', '#3b91c9');
  drawChart('light-chart', 'light', '#d99b32');
});
