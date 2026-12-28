import fs from 'node:fs';
import path from 'node:path';

const DEG2RAD = Math.PI / 180;
const DAY_NAMES_EN = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
const SIM_FRAME_COUNT = 28; // 7 days * 4 synoptic frames/day (every 6h)

const MODEL_CONFIG = {
  ecmwf: {
    apiParam: '&models=ecmwf_ifs025',
    file: 'weather-grid-ecmwf.json',
    alias: 'weather-grid.json',
    label: 'ECMWF IFS 0.25°',
  },
  gfs: {
    apiParam: '&models=gfs_seamless',
    file: 'weather-grid-gfs.json',
    alias: null,
    label: 'NOAA GFS',
  },
  icon: {
    apiParam: '&models=icon_seamless',
    file: 'weather-grid-icon.json',
    alias: null,
    label: 'DWD ICON',
  },
};

// 21 x 48 + 2 poles = 1,010 points (8° lat x 7.5° lon) for ECMWF / ICON
const WX_SIM_LATS = Array.from({ length: 21 }, (_, i) => -80 + i * 8);
const WX_SIM_LONS = Array.from({ length: 48 }, (_, i) => -180 + i * 7.5);

// 14 x 36 + 2 poles = 506 global base points for GFS background
const GFS_BASE_LATS = [-78, -66, -54, -42, -30, -18, -6, 6, 18, 30, 42, 54, 66, 78];
const GFS_BASE_LONS = Array.from({ length: 36 }, (_, i) => -175 + i * 10);

// High-resolution Continental US + offshore East Coast / Nor'easter box (1.5° x 1.5° -> 19 x 42 = 798 pts)
const US_HIRES_BOX = { minLat: 24, maxLat: 51, minLon: -126, maxLon: -64.5, step: 1.5 };

function buildCoords(modelKey) {
  const coords = [];
  if (modelKey === 'gfs') {
    for (let r = 0; r < GFS_BASE_LATS.length; r++) {
      for (let c = 0; c < GFS_BASE_LONS.length; c++) {
        coords.push([
          GFS_BASE_LATS[r],
          GFS_BASE_LONS[c],
          Number(Math.max(0.18, Math.cos(GFS_BASE_LATS[r] * DEG2RAD)).toFixed(4)),
        ]);
      }
    }
    coords.push([-89.9, 0, 0.85]);
    coords.push([89.9, 0, 0.85]);
    for (let lat = US_HIRES_BOX.minLat; lat <= US_HIRES_BOX.maxLat + 1e-6; lat += US_HIRES_BOX.step) {
      for (let lon = US_HIRES_BOX.minLon; lon <= US_HIRES_BOX.maxLon + 1e-6; lon += US_HIRES_BOX.step) {
        coords.push([Number(lat.toFixed(2)), Number(lon.toFixed(2)), 0.14]);
      }
    }
    return { coords, hiResBox: { minLat: US_HIRES_BOX.minLat, maxLat: US_HIRES_BOX.maxLat, minLon: US_HIRES_BOX.minLon, maxLon: US_HIRES_BOX.maxLon } };
  }

  for (let r = 0; r < WX_SIM_LATS.length; r++) {
    for (let c = 0; c < WX_SIM_LONS.length; c++) {
      coords.push([
        WX_SIM_LATS[r],
        WX_SIM_LONS[c],
        Number(Math.max(0.14, Math.cos(WX_SIM_LATS[r] * DEG2RAD)).toFixed(4)),
      ]);
    }
  }
  coords.push([-89.9, 0, 0.80]);
  coords.push([89.9, 0, 0.80]);
  return { coords, hiResBox: null };
}

function formatFrameUtcLabel(isoStr) {
  if (!isoStr || !isoStr.includes('T')) return 'LIVE';
  const [dPart, tPart] = isoStr.split('T');
  const [y, m, d] = dPart.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
  const dayName = DAY_NAMES_EN[dt.getUTCDay()] || 'DAY';
  return `${dayName} ${String(d).padStart(2, '0')} ${tPart.slice(0, 2)}z`;
}

async function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function fetchChunks(coords, modelParam) {
  const CHUNK_SIZE = 128; // 1,010 pts -> 8 chunks
  const chunks = [];
  for (let i = 0; i < coords.length; i += CHUNK_SIZE) {
    chunks.push(coords.slice(i, i + CHUNK_SIZE));
  }

  const out = [];
  let callsThisMinute = 0;

  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i];
    // Respect Open-Meteo's 600 calls/min limit strictly by pausing 65s before exceeding ~512 calls
    if (callsThisMinute + chunk.length > 520) {
      console.log(`Pausing 65s before chunk ${i + 1}/${chunks.length} to respect 600/min API limit...`);
      await sleep(65000);
      callsThisMinute = 0;
    }

    const lats = chunk.map((p) => p[0]).join(',');
    const lons = chunk.map((p) => p[1]).join(',');
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${lats}&longitude=${lons}&hourly=pressure_msl,temperature_2m,cloud_cover,precipitation,wind_speed_10m,wind_direction_10m&forecast_days=8&timezone=GMT${modelParam}`;

    let res = null;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        res = await fetch(url);
        if (res.status === 429) {
          const body = await res.text().catch(() => '');
          if (/minutely/i.test(body) && attempt < 3) {
            console.warn(`Chunk ${i + 1} hit minutely 429 (attempt ${attempt}/3), waiting 65s...`);
            await sleep(65000);
            callsThisMinute = 0;
            continue;
          }
          const err = new Error(`Chunk ${i + 1} HTTP 429: ${body.slice(0, 200)}`);
          err.status = 429;
          throw err;
        }
        if (res.status >= 500 && attempt < 3) {
          console.warn(`Chunk ${i + 1} HTTP ${res.status} (attempt ${attempt}/3), retrying in ${attempt * 6}s...`);
          await sleep(attempt * 6000);
          continue;
        }
        break;
      } catch (fetchErr) {
        if (fetchErr && fetchErr.status === 429) throw fetchErr;
        if (attempt >= 3) throw fetchErr;
        console.warn(`Chunk ${i + 1} network error (attempt ${attempt}/3): ${fetchErr.message}. Retrying in ${attempt * 6}s...`);
        await sleep(attempt * 6000);
      }
    }

    if (!res.ok) {
      const body = await res.text().catch(() => '');
      const err = new Error(`Chunk ${i + 1} HTTP ${res.status}: ${body.slice(0, 200)}`);
      err.status = res.status;
      throw err;
    }

    const j = await res.json();
    if (!Array.isArray(j) || j.length !== chunk.length) {
      throw new Error(`Chunk ${i} incomplete (${Array.isArray(j) ? j.length : 'non-array'} vs ${chunk.length})`);
    }
    out.push(...j);
    callsThisMinute += chunk.length;
    console.log(`  Chunk ${i + 1}/${chunks.length} OK (${chunk.length} pts)`);
    if (i < chunks.length - 1) await sleep(1500);
  }
  return out;
}

async function main() {
  const argModel = (process.argv[2] || 'ecmwf').toLowerCase();
  const cfg = MODEL_CONFIG[argModel];
  if (!cfg) {
    throw new Error(`Unknown model "${argModel}". Expected one of: ${Object.keys(MODEL_CONFIG).join(', ')}`);
  }

  const { coords, hiResBox } = buildCoords(argModel);
  console.log(`Fetching ${coords.length} pts for ${cfg.label} (${argModel})${hiResBox ? ' [includes 1.5° US hi-res box]' : ''}...`);
  const data = await fetchChunks(coords, cfg.apiParam);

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
    const rArr = new Array(coords.length);
    const wxArr = new Array(coords.length);
    const wyArr = new Array(coords.length);
    const wzArr = new Array(coords.length);
    for (let i = 0; i < coords.length; i++) {
      const hr = data[i]?.hourly || {};
      const pv = hr.pressure_msl?.[hIdx];
      const tv = hr.temperature_2m?.[hIdx];
      const cv = hr.cloud_cover?.[hIdx];
      const rv = hr.precipitation?.[hIdx];
      const ws = typeof hr.wind_speed_10m?.[hIdx] === 'number' ? hr.wind_speed_10m[hIdx] : 0;
      const wd = typeof hr.wind_direction_10m?.[hIdx] === 'number' ? hr.wind_direction_10m[hIdx] : 0;
      pArr[i] = typeof pv === 'number' ? Number(pv.toFixed(1)) : 1013.2;
      tArr[i] = typeof tv === 'number' ? Number(tv.toFixed(1)) : 0;
      cArr[i] = typeof cv === 'number' ? Math.round(cv) : 0;
      rArr[i] = typeof rv === 'number' ? Number(rv.toFixed(2)) : 0;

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
      rArr,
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
    model: argModel,
    hiResBox,
    coords,
    frames,
  };

  const outDir = process.env.OUT_DIR ? path.resolve(process.env.OUT_DIR) : process.cwd();
  fs.mkdirSync(outDir, { recursive: true });
  const outPath = path.join(outDir, cfg.file);
  const serialized = JSON.stringify(payload);
  fs.writeFileSync(outPath, serialized);
  console.log(`Wrote ${outPath} (${(serialized.length / 1024).toFixed(1)} KB, model=${argModel}, pts=${coords.length}, updatedUtc=${updatedUtc})`);

  if (cfg.alias) {
    const aliasPath = path.join(outDir, cfg.alias);
    fs.writeFileSync(aliasPath, serialized);
    console.log(`Updated alias ${aliasPath}`);
  }
}

main().catch((err) => {
  console.error('Fatal error:', err);
  process.exit(1);
});
