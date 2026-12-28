import fs from 'node:fs';
import path from 'node:path';

const DEG2RAD = Math.PI / 180;
const DAY_NAMES_EN = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
const SIM_FRAME_COUNT = 28; // 7 days * 4 synoptic frames/day (every 6h)
const WX_SIM_LATS = [-78, -66, -54, -42, -30, -18, -6, 6, 18, 30, 42, 54, 66, 78];
const WX_SIM_LONS = Array.from({ length: 36 }, (_, i) => -175 + i * 10);

function buildCoords() {
  const coords = [];
  for (let r = 0; r < WX_SIM_LATS.length; r++) {
    for (let c = 0; c < WX_SIM_LONS.length; c++) {
      coords.push([
        WX_SIM_LATS[r],
        WX_SIM_LONS[c],
        Number(Math.max(0.18, Math.cos(WX_SIM_LATS[r] * DEG2RAD)).toFixed(4)),
      ]);
    }
  }
  coords.push([-89.9, 0, 0.85]);
  coords.push([89.9, 0, 0.85]);
  return coords;
}

function formatFrameUtcLabel(isoStr) {
  if (!isoStr || !isoStr.includes('T')) return 'LIVE';
  const [dPart, tPart] = isoStr.split('T');
  const [y, m, d] = dPart.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
  const dayName = DAY_NAMES_EN[dt.getUTCDay()] || 'DAY';
  return `${dayName} ${String(d).padStart(2, '0')} ${tPart.slice(0, 2)}z`;
}

async function fetchChunks(coords, modelParam) {
  const CHUNK_SIZE = 128; // 506 pts -> 4 chunks under Open-Meteo's 600 calls/min limit
  const chunks = [];
  for (let i = 0; i < coords.length; i += CHUNK_SIZE) {
    chunks.push(coords.slice(i, i + CHUNK_SIZE));
  }
  const out = [];
  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i];
    const lats = chunk.map((p) => p[0]).join(',');
    const lons = chunk.map((p) => p[1]).join(',');
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${lats}&longitude=${lons}&hourly=pressure_msl,temperature_2m,cloud_cover,wind_speed_10m,wind_direction_10m&forecast_days=8&timezone=GMT${modelParam}`;
    const res = await fetch(url);
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      const err = new Error(`Chunk ${i} HTTP ${res.status}: ${body.slice(0, 200)}`);
      err.status = res.status;
      throw err;
    }
    const j = await res.json();
    if (!Array.isArray(j) || j.length !== chunk.length) {
      throw new Error(`Chunk ${i} incomplete (${Array.isArray(j) ? j.length : 'non-array'} vs ${chunk.length})`);
    }
    out.push(...j);
    if (i < chunks.length - 1) {
      await new Promise((r) => setTimeout(r, 1200));
    }
  }
  return out;
}

async function main() {
  const coords = buildCoords();
  let data = null;
  let model = 'ecmwf';
  try {
    console.log(`Fetching ${coords.length} pts (ECMWF IFS 0.25°)...`);
    data = await fetchChunks(coords, '&models=ecmwf_ifs025');
  } catch (err) {
    if (err && err.status === 429) throw err;
    console.warn('ECMWF fetch failed, falling back to default Open-Meteo model:', err.message);
    model = 'live';
    data = await fetchChunks(coords, '');
  }

  const refTimes = data[0]?.hourly?.time || [];
  const nowIsoHour = new Date().toISOString().slice(0, 13) + ':00';
  const foundIdx = refTimes.indexOf(nowIsoHour);
  const curIdx = foundIdx >= 0 ? foundIdx : 0;

  const frames = [];
  for (let f = 0; f < SIM_FRAME_COUNT; f++) {
    const hIdx = Math.min(refTimes.length - 1, curIdx + f * 6);
    const pArr = new Array(coords.length);
    const tArr = new Array(coords.length);
    const cArr = new Array(coords.length);
    const wxArr = new Array(coords.length);
    const wyArr = new Array(coords.length);
    const wzArr = new Array(coords.length);
    for (let i = 0; i < coords.length; i++) {
      const hr = data[i]?.hourly || {};
      const pv = hr.pressure_msl?.[hIdx];
      const tv = hr.temperature_2m?.[hIdx];
      const cv = hr.cloud_cover?.[hIdx];
      const ws = typeof hr.wind_speed_10m?.[hIdx] === 'number' ? hr.wind_speed_10m[hIdx] : 0;
      const wd = typeof hr.wind_direction_10m?.[hIdx] === 'number' ? hr.wind_direction_10m[hIdx] : 0;
      pArr[i] = typeof pv === 'number' ? Number(pv.toFixed(1)) : 1013.2;
      tArr[i] = typeof tv === 'number' ? Number(tv.toFixed(1)) : 0;
      cArr[i] = typeof cv === 'number' ? Math.round(cv) : 0;

      const latRad = coords[i][0] * DEG2RAD;
      const lonRad = coords[i][1] * DEG2RAD;
      const dirRad = wd * DEG2RAD;
      const uTo = -ws * Math.sin(dirRad);
      const vTo = -ws * Math.cos(dirRad);
      const cl = Math.cos(latRad), sl = Math.sin(latRad);
      const cn = Math.cos(lonRad), sn = Math.sin(lonRad);
      wxArr[i] = Number((uTo * cn + vTo * (-sl * sn)).toFixed(2));
      wyArr[i] = Number((vTo * cl).toFixed(2));
      wzArr[i] = Number((uTo * (-sn) + vTo * (-sl * cn)).toFixed(2));
    }
    const iso = refTimes[hIdx] || '';
    frames.push({
      timeIso: iso,
      label: formatFrameUtcLabel(iso),
      pArr,
      tArr,
      cArr,
      wxArr,
      wyArr,
      wzArr,
    });
  }

  const firstIso = frames[0]?.timeIso || '';
  const updatedUtc = firstIso.includes('T') ? firstIso.split('T')[1].slice(0, 5) + 'z' : 'live';
  const payload = {
    ts: Date.now(),
    updatedUtc,
    model,
    coords,
    frames,
  };

  const outPath = path.join(process.cwd(), 'weather-grid.json');
  fs.writeFileSync(outPath, JSON.stringify(payload));
  console.log(`Wrote ${outPath} (${(fs.statSync(outPath).size / 1024).toFixed(1)} KB, model=${model}, updatedUtc=${updatedUtc})`);
}

main().catch((err) => {
  console.error('Fatal error:', err);
  process.exit(1);
});
