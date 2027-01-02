// Creek Peek health check (runs every 8 hours from .github/workflows/health-check.yml).
//
// Calls the same outside services the app uses, for a few sample rivers, and writes health.json.
// A "fail" means something people would notice in the app; a "warn" is worth a look but not an email.
// Checks that fail are tried again after a pause (NOAA and USGS have short gaps while they update);
// only failures that are still there after the retry make the run fail, and GitHub emails the owner.
//
// Claude can read the result at https://raw.githubusercontent.com/etrout01-bot/creekpeek-data/main/health.json

import { readFile, writeFile } from 'node:fs/promises';
import { updateLog, readLog } from './job-log.mjs';

const RETRY_WAIT_MIN = Number(process.env.RETRY_WAIT_MIN ?? 20);
const HOUR = 3600e3;
const UA = { 'User-Agent': 'CreekPeek health check (github.com/etrout01-bot/creekpeek-data)', Accept: 'application/json' };

// Sample rivers: gauges of each kind and two NOAA-modeled streams.
const GAUGES = [
  { id: '03513000', name: 'Tuckasegee River at Bryson City', reach: 19730694, official: 'TKSN7', lat: 35.4285, lon: -83.4471 },
  { id: '03441000', name: 'Davidson River near Brevard', reach: 22164500, lat: 35.2729, lon: -82.7059 },
  { id: '03512000', name: 'Oconaluftee River at Birdtown', reach: 19730516, lat: 35.4614, lon: -83.3540 },
];
const MODELED = [
  { reach: 19728612, name: 'Raven Fork (lower, stocked)' },
  { reach: 19728644, name: 'Deep Creek (Smokies)' },
];
const SITE = 'https://creekpeek.netlify.app/';
const RAW = 'https://raw.githubusercontent.com/etrout01-bot/creekpeek-data/main/';

// ---------- helpers ----------
async function get(url, { json = true, timeout = 30e3 } = {}) {
  let res;
  try { res = await fetch(url, { headers: json ? UA : { 'User-Agent': UA['User-Agent'] }, signal: AbortSignal.timeout(timeout), redirect: 'follow' }); }
  catch (e) { throw new Error(`couldn't reach ${new URL(url).host} (${e.name === 'TimeoutError' ? 'no answer in ' + timeout / 1e3 + ' s' : (e.cause && e.cause.code) || e.message})`); }
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${new URL(url).host}`);
  return json ? res.json() : res.text();
}
const ago = t => { const h = (Date.now() - t) / HOUR; return h < 1 ? `${Math.round(h * 60)} min ago` : `${h.toFixed(1)} h ago`; };
const usgs = (path, q) => { const u = new URL('https://api.waterdata.usgs.gov/ogcapi/v0/collections' + path); u.searchParams.set('f', 'json'); for (const k in q) u.searchParams.set(k, q[k]); return u.toString(); };
const nwps = (reach, series) => `https://api.water.noaa.gov/nwps/v1/reaches/${reach}/streamflow?series=${series}`;
const pts = s => ((s && s.data) || []).filter(d => d.flow != null && d.flow >= 0 && isFinite(Date.parse(d.validTime)));
class Warn extends Error {}   // throw new Warn(...) for a warning instead of a failure

// NOAA's 10-day model forecast, the way the app reads it (index.html nwmMedium): blend, else medium range.
async function medium(reach) {
  const b = await get(nwps(reach, 'medium_range_blend')).catch(() => null);
  const bs = b && b.mediumRangeBlend, bp = pts(bs && (bs.series || bs.mean));
  if (bp.length) return { src: 'blend', n: bp.length, last: Date.parse(bp.at(-1).validTime) };
  const m = await get(nwps(reach, 'medium_range')).catch(() => null), mr = (m && m.mediumRange) || {};
  const all = Object.entries(mr).filter(([k]) => /^(mean|series|member\d+)$/.test(k)).map(([, v]) => pts(v)).filter(p => p.length);
  if (!all.length) return null;
  const longest = all.sort((a, b) => b.length - a.length)[0];
  return { src: 'medium range', n: longest.length, last: Date.parse(longest.at(-1).validTime) };
}

// ---------- checks ----------
// Each check returns a short detail string, or throws (Error = fail, Warn = warning).
const checks = [];
const check = (area, name, fn) => checks.push({ area, name, fn });

// USGS gauges
for (const g of GAUGES) {
  check('USGS', `Latest flow: ${g.name}`, async () => {   // one quiet gauge is a warning; all of them is a failure (next check)
    const j = await get(usgs('/continuous/items', { monitoring_location_id: 'USGS-' + g.id, parameter_code: '00060', time: 'PT12H', limit: '1000', skipGeometry: 'true', properties: 'time,value' })).catch(e => { throw new Warn(e.message); });
    const f = (j.features || []).map(x => [Date.parse(x.properties.time), parseFloat(x.properties.value)]).filter(([t, v]) => isFinite(t) && isFinite(v)).sort((a, b) => a[0] - b[0]);
    if (!f.length) throw new Warn('no readings in the last 12 hours (this gauge may be down; the app shows its last saved reading)');
    const [t, v] = f.at(-1);
    if (Date.now() - t > 4 * HOUR) throw new Warn(`last reading ${ago(t)} (${v} cfs)`);
    return `${v} cfs, ${ago(t)}`;
  });
}
check('USGS', 'Latest flow: at least one sample gauge is reporting', async () => {
  for (const g of GAUGES) {
    const j = await get(usgs('/continuous/items', { monitoring_location_id: 'USGS-' + g.id, parameter_code: '00060', time: 'PT4H', limit: '100', skipGeometry: 'true', properties: 'time,value' })).catch(() => null);
    if (j && (j.features || []).length) return `${g.name} is reporting`;
  }
  throw new Error('none of the sample gauges has a reading in the last 4 hours: the USGS data service may be down, so every gauged river in the app is stale');
});
check('USGS', 'Gauge details (location, drainage area)', async () => {
  const j = await get(usgs('/monitoring-locations/items/USGS-' + GAUGES[0].id, {}));
  if (!j.geometry || !j.properties) throw new Error('unexpected reply (the app uses this for each gauge\'s map point and weather)');
  return j.properties.monitoring_location_name || 'ok';
});
check('USGS', 'Normal flows (percentiles for today)', async () => {
  const d = new Date(), k = `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const u = new URL('https://api.waterdata.usgs.gov/statistics/v0/observationNormals');
  for (const [a, b] of Object.entries({ monitoring_location_id: 'USGS-' + GAUGES[0].id, parameter_code: '00060', normal_type: 'DOY', computation_type: 'percentile', start_date: k, end_date: k })) u.searchParams.set(a, b);
  const j = await get(u.toString());
  const n = (j.features || []).flatMap(f => (f.properties && f.properties.data) || []).flatMap(x => x.values || []).length;
  if (!n) throw new Error('no normals returned: the app could not color flows Low/Normal/High or give a verdict');
  return `${n} value sets`;
});
check('USGS', 'Sensor readings (latest values)', async () => {
  const j = await get(usgs('/latest-continuous/items', { monitoring_location_id: 'USGS-' + GAUGES[0].id, parameter_code: '00060', skipGeometry: 'true' }));
  if (!(j.features || []).length) throw new Warn('no latest values returned (the Now tab\'s sensor box would be empty)');
  return `${j.features.length} value(s)`;
});

// Creek Peek's own copy of NOAA's 10-day forecasts (written by save-forecasts.mjs in this repository).
let savedP = null;
const savedForecasts = () => (savedP ||= readFile(new URL('../forecasts.json', import.meta.url), 'utf8').then(JSON.parse));

// NOAA National Water Model and river forecasts
for (const m of MODELED) {
  check('NOAA', `Modeled flow now: ${m.name}`, async () => {
    const j = await get(nwps(m.reach, 'analysis_assimilation'));
    const p = pts(j.analysisAssimilation && (j.analysisAssimilation.series || j.analysisAssimilation.mean));
    if (!p.length) throw new Error('no current modeled flow (1,670 modeled waters in the app would show no reading)');
    const t = Date.parse(p.at(-1).validTime);
    if (Date.now() - t > 8 * HOUR) throw new Warn(`latest modeled flow is ${ago(t)}`);
    return `${Math.round(p.at(-1).flow * 10) / 10} cfs, ${ago(t)}`;
  });
}
check('NOAA', '18-hour flow forecast (short range)', async () => {
  const res = [];
  for (const r of [...GAUGES, ...MODELED]) { const j = await get(nwps(r.reach, 'short_range')).catch(() => null); res.push(pts(j && j.shortRange && (j.shortRange.series || j.shortRange.mean)).length); }
  const ok = res.filter(n => n > 0).length;
  if (!ok) throw new Error('empty for every sample river: no flow forecast on the Now graph, the 3-day card or My Trips');
  if (ok < res.length) throw new Warn(`empty for ${res.length - ok} of ${res.length} sample rivers`);
  return `ok for all ${res.length} sample rivers`;
});
check('NOAA', '10-day flow forecast (medium range)', async () => {
  const res = [];
  for (const r of [...GAUGES, ...MODELED]) res.push(await medium(r.reach).catch(() => null));
  const ok = res.filter(Boolean);
  if (!ok.length) {
    // NOAA is empty (it is most of the day: it serves each run for only an hour or so). App 2.1+ then uses Creek Peek's
    // saved copy (forecasts.json): OK while that copy is from a NOAA run in the last 20 hours and reaches 2+ days ahead,
    // a warning if it's older but still reaches 2+ days, a failure if it's missing or too short.
    const saved = await savedForecasts().catch(() => null);
    const ahead = [...GAUGES, ...MODELED].map(r => saved && saved.reaches && saved.reaches[r.reach]).filter(Boolean)
      .map(x => (x.t0 + (x.q.length - 1) * (x.dt || 1) * HOUR - Date.now()) / 864e5);
    if (ahead.length && Math.min(...ahead) >= 2) { const sr = Math.max(...[...GAUGES, ...MODELED].map(r => Date.parse(saved.reaches[r.reach]?.ref || '') || 0)); if (Date.now() - sr <= 20 * HOUR) return `NOAA is empty right now (normal between runs); the app uses Creek Peek's saved copy of NOAA's ${new Date(sr).toISOString().slice(0, 13)}Z run, about ${Math.min(...ahead).toFixed(1)} days ahead`; throw new Warn(`NOAA is empty for every sample river; app 2.1+ uses Creek Peek's saved copy (forecasts.json, NOAA's ${String(saved.reaches[MODELED[0].reach]?.ref || '').slice(0, 13).replace('T', ' ')}Z run), about ${Math.min(...ahead).toFixed(1)} days ahead`); }
    throw new Error('empty for every sample river (blend and medium range), and the saved copy (forecasts.json) is missing or too old: days 2-6 of the 3-day card and My Trips show "No flow forecast"');
  }
  const days = Math.min(...ok.map(x => (x.last - Date.now()) / 864e5));
  if (ok.length < res.length) throw new Warn(`empty for ${res.length - ok.length} of ${res.length} sample rivers`);
  if (days < 3) throw new Warn(`only reaches ${days.toFixed(1)} days ahead`);
  return `from ${[...new Set(ok.map(x => x.src))].join(' / ')}, about ${days.toFixed(1)} days ahead`;
});
check('Data', 'Saved NOAA forecasts (forecasts.json)', async () => {
  const d = await savedForecasts();
  const rs = Object.values(d.reaches || {}); if (!rs.length) throw new Error('no reaches in forecasts.json');
  // The job runs hourly but only rewrites forecasts.json when NOAA has a new run, so judge by the NOAA run saved.
  const newest = Math.max(...rs.map(x => x.at || 0)), made = Date.parse(d.made);
  const run = Math.max(...rs.map(x => Date.parse(x.ref || '') || 0)), runTxt = run ? `NOAA's ${new Date(run).toISOString().slice(0, 13)}Z run` : 'an unknown NOAA run';
  if (Date.now() - newest > 48 * HOUR) throw new Error(`newest saved forecast is ${ago(newest)}: the app has no backup when NOAA is empty`);
  if (!run || Date.now() - run > 20 * HOUR) throw new Warn(`newest saved forecast is ${runTxt} (${run ? ago(run) : 'unknown age'}); NOAA makes one every 6 hours, so the hourly save-forecasts job may be missing them`);
  return `${rs.length} reaches from ${runTxt} (${ago(run)}); saved ${ago(made)}, ${d.ok} new, ${d.kept} kept`;
});
// forecast-runs.json: when the hourly save-forecasts job first got each NOAA run. Warns if one was missed.
check('Data', 'NOAA run log (forecast-runs.json)', async () => {
  let log; try { log = JSON.parse(await readFile(new URL('../forecast-runs.json', import.meta.url), 'utf8')); }
  catch (e) { throw new Warn('forecast-runs.json is missing or unreadable'); }
  const et = t => new Date(t).toLocaleString('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const hourly = (log.runs || []).filter(x => x.checks === 'hourly');
  if (!hourly.length) return `${(log.runs || []).length} runs logged from the old schedule; waiting for the first hourly one`;
  // Every 6-hour NOAA run since the first hourly entry, and old enough (12 h) that the job should have it by now.
  const have = new Set(log.runs.map(x => x.run)), first = Date.parse(hourly[0].run), missed = [];
  for (let t = first; t <= Date.now() - 12 * HOUR; t += 6 * HOUR)
    if (t > Date.now() - 3 * 864e5 && !have.has(new Date(t).toISOString().replace('.000', ''))) missed.push(new Date(t).toISOString().slice(0, 13) + 'Z');
  const week = hourly.filter(x => Date.parse(x.run) > Date.now() - 7 * 864e5), d = week.map(x => x.after_h).sort((a, b) => a - b);
  const typ = d.length ? `, NOAA's API had them ${d[Math.floor(d.length / 2)]} h after run time (${d[0]}-${d.at(-1)} h)` : '';
  if (missed.length) throw new Warn(`missed NOAA's ${missed.join(', ')} run${missed.length > 1 ? 's' : ''}: the hourly check may be missing NOAA's window`);
  const last = hourly.at(-1);
  return `${week.length} hourly-caught runs in 7 days${typ}; latest ${last.run.slice(0, 13)}Z, got ${et(Date.parse(last.seen))} ET`;
});
// logs/: problems the other jobs logged (see LOGS.md). Shown here so one place lists everything; those jobs send
// their own email when a real problem has lasted a day, so this check only warns.
check('Data', 'Background job problems (logs/)', async () => {
  const et = t => new Date(t).toLocaleString('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const open = ['stocking', 'forecasts'].flatMap(j => (readLog(new URL(`../logs/${j}.json`, import.meta.url)).entries || [])
    .filter(e => !e.resolved).map(e => `${j}: ${e.source} ${e.level === 'fail' ? 'failing' : 'warning'} since ${et(e.first)} ET (${e.runs} run${e.runs > 1 ? 's' : ''}): ${e.error}`));
  if (open.length) throw new Warn(open.join(' · '));
  return 'no open problems';
});
check('NOAA', 'Official NWS river forecast (Tuckasegee at Bryson City)', async () => {
  const j = await get(`https://api.water.noaa.gov/nwps/v1/gauges/${GAUGES[0].official}/stageflow/forecast`);
  const issued = Date.parse(j.issuedTime);
  if (!(j.data || []).length) throw new Warn('no official forecast points (the app falls back to the model)');
  if (!isFinite(issued) || Date.now() - issued > 2 * 864e5) throw new Warn(`issued ${isFinite(issued) ? ago(issued) : 'at an unknown time'}; the app uses the model when it's over 2 days old`);
  return `${j.data.length} points, issued ${ago(issued)}`;
});

// National Weather Service
check('NWS', 'Weather: point lookup, hourly, daily and rain grid', async () => {
  const g = GAUGES[0];
  const pt = await get(`https://api.weather.gov/points/${g.lat.toFixed(4)},${g.lon.toFixed(4)}`);
  const p = pt.properties || {};
  if (!p.forecast || !p.forecastHourly || !p.forecastGridData) throw new Error('point lookup is missing forecast links');
  const [h, d, grid] = await Promise.all([get(p.forecastHourly), get(p.forecast), get(p.forecastGridData)]);
  const hp = (h.properties && h.properties.periods) || [], dp = (d.properties && d.properties.periods) || [];
  const qpf = ((grid.properties && grid.properties.quantitativePrecipitation) || {}).values || [];
  const miss = [!hp.length && 'hourly', !dp.length && 'daily (Next 3 days / trip weather)', !qpf.length && 'rain amounts'].filter(Boolean);
  if (miss.length) throw new Error('empty: ' + miss.join(', '));
  return `${hp.length} hours, ${dp.length} periods, ${qpf.length} rain blocks`;
});

// Iowa State Mesonet (rain that fell)
// Rain that fell, source 1 (NWS, official): the River Forecast Centers' observed rain (radar + rain gauges, checked by
// forecasters, ~4 km grid), the same estimate NWS river forecasts use. Rolling totals for the last 24 hours, 3 and 4
// days. Cells with no data come back as "NoData" or -10000. Planned as the app's main rain source in 3.0.
const QPE = 'https://mapservices.weather.noaa.gov/raster/rest/services/obs/rfc_qpe/MapServer/identify';
const qpeAt = async (lat, lon) => {
  const u = new URL(QPE);
  for (const [k, v] of Object.entries({ geometry: `${lon},${lat}`, geometryType: 'esriGeometryPoint', sr: '4326', layers: 'all:28,40,44',
    tolerance: '0', mapExtent: `${lon - 0.5},${lat - 0.5},${lon + 0.5},${lat + 0.5}`, imageDisplay: '100,100,96', returnGeometry: 'false', f: 'json' })) u.searchParams.set(k, v);
  const j = await get(u.toString());
  if (j && j.error) throw new Error(`NWS map service error: ${j.error.message || j.error.code}`);
  const out = {};
  for (const r of (j && j.results) || []) {
    const m = r.layerName === 'Image' && /nws_precip_(last24hours|last3days|last4days)_conus$/.exec((r.attributes && r.attributes.name) || '');
    const v = m && Number(r.attributes['Classify.Pixel Value']);
    if (m && isFinite(v) && v >= 0) out[m[1]] = v;
  }
  return out;
};
check('Rain', 'Rain that fell (NWS River Forecast Centers, observed)', async () => {
  const got = [];
  for (const g of GAUGES.slice(0, 2)) {
    let v; try { v = await qpeAt(g.lat, g.lon); } catch (e) { await new Promise(r => setTimeout(r, 5e3)); v = await qpeAt(g.lat, g.lon); }
    if (v.last24hours == null || v.last3days == null) throw new Warn(`no 24-hour or 3-day value for ${g.name}`);
    got.push(`${g.name.split(' ')[0]} ${v.last24hours.toFixed(2)} in 24 h, ${v.last3days.toFixed(2)} in 3 days`);
  }
  return got.join('; ');
});

// Rain that fell, source 2 (Iowa State Mesonet, MRMS radar): what the app uses today. Its multiday service returns no
// radar values at all when the dates cross Jan 1 (found Jan 2, 2027), so ask one year at a time and merge. One retry
// after 5 s: GitHub's servers are sometimes refused in under a second (ETIMEDOUT) while the site works elsewhere.
check('Rain', 'Rain that fell (Iowa State Mesonet, radar estimate)', async () => {
  const ymd = d => d.toISOString().slice(0, 10), g = GAUGES[0];
  const start = new Date(Date.now() - 3 * 864e5), end = new Date();
  const spans = start.getUTCFullYear() === end.getUTCFullYear() ? [[start, end]]
    : [[start, new Date(Date.UTC(start.getUTCFullYear(), 11, 31))], [new Date(Date.UTC(end.getUTCFullYear(), 0, 1)), end]];
  const one = ([a, b]) => get(`https://mesonet.agron.iastate.edu/iemre/multiday/${ymd(a)}/${ymd(b)}/${g.lat.toFixed(3)}/${g.lon.toFixed(3)}/json`);
  let days = [];
  try {
    for (const sp of spans) {
      let j; try { j = await one(sp); } catch (e) { await new Promise(r => setTimeout(r, 5e3)); j = await one(sp); }
      days = days.concat((j && j.data) || []);
    }
  } catch (e) { throw new Warn(`${e.message} (the Now tab's "Rain that fell" box is left out until it's back)`); }
  const n = days.filter(x => typeof x.mrms_precip_in === 'number').length;
  if (!n) throw new Warn('no rainfall values returned (the Now tab\'s "Rain that fell" box would be blank)');
  return `${n} days with values${spans.length > 1 ? ' (asked one year at a time: the dates cross Jan 1)' : ''}`;
});

// Creek Peek's own data (this repository)
check('Data', 'Stocking data is fresh (stocking.json)', async () => {
  const j = JSON.parse(await readFile(new URL('../stocking.json', import.meta.url), 'utf8'));
  const t = Date.parse(j.checked);
  const bad = Object.entries(j.status || {}).filter(([, s]) => s && s.ok === false).map(([k, s]) => `${k}${s.error ? ': ' + s.error : ''}`);
  if (!isFinite(t) || Date.now() - t > 30 * HOUR) throw new Error(`last checked ${isFinite(t) ? ago(t) : 'never'}: the stocking job (update-stocking.yml / cron-job.org) may have stopped`);
  if (bad.length) throw new Warn('a source could not be read on the last run: ' + bad.join('; '));
  return `checked ${ago(t)}, ${(j.stocked || []).length} confirmed stockings`;
});
check('Data', 'Partner file loads (partners.json)', async () => {
  const j = await get(RAW + 'partners.json');
  const list = Array.isArray(j) ? j : j.partners;
  if (!Array.isArray(list)) throw new Error('partners.json is not in the expected shape');
  const logos = list.map(p => p.logo).filter(Boolean);
  const broken = [];
  for (const l of logos) { const u = /^https?:/.test(l) ? l : RAW + l.replace(/^\.?\//, ''); const r = await fetch(u, { method: 'HEAD' }).catch(() => null); if (!r || !r.ok) broken.push(l); }
  if (broken.length) throw new Warn(`missing logo file(s): ${broken.join(', ')}`);
  return `${list.length} partner entr${list.length === 1 ? 'y' : 'ies'}`;
});

// The website
check('Website', 'creekpeek.netlify.app is up', async () => {
  const html = await get(SITE, { json: false });
  const v = (html.match(/APP_VERSION\s*=\s*'([^']+)'/) || [])[1];
  if (!v) throw new Error('the page loaded but doesn\'t look like Creek Peek (no APP_VERSION)');
  const sw = await get(SITE + 'sw.js', { json: false });
  const swv = (sw.match(/VERSION\s*=\s*'creekpeek-([^']+)'/) || [])[1];
  if (swv !== v) throw new Warn(`index.html is ${v} but sw.js is ${swv || 'unknown'}: phones may keep an old offline copy`);
  for (const p of ['privacy.html', 'support.html', 'manifest.webmanifest', 'vendor/chart.umd.min.js']) { const r = await fetch(SITE + p, { method: 'HEAD' }).catch(e => { throw new Error(`couldn't reach the site for ${p}`); }); if (!r.ok) throw new Error(`${p} returns HTTP ${r.status}`); }
  return `version ${v}`;
});
check('Website', 'Old address redirects (ncriverinfo.netlify.app)', async () => {
  const r = await fetch('https://ncriverinfo.netlify.app/', { headers: { 'User-Agent': UA['User-Agent'] } }).catch(() => { throw new Warn("couldn't reach ncriverinfo.netlify.app"); });
  if (!r.ok) throw new Warn(`HTTP ${r.status}`);
  const t = await r.text();
  if (!/creekpeek\.netlify\.app/i.test(t)) throw new Warn('the page no longer points to creekpeek.netlify.app');
  return 'ok';
});
check('App Store', 'iPhone app listing', async () => {
  const j = await get('https://itunes.apple.com/lookup?bundleId=com.creekpeek.app&country=us');
  const a = (j.results || [])[0];
  if (!a) throw new Warn('not found in the US App Store lookup');
  return `version ${a.version}, released ${String(a.currentVersionReleaseDate || '').slice(0, 10)}`;
});

// ---------- run ----------
async function run(c) {
  const t0 = Date.now();
  try { return { ...c, level: 'ok', detail: await c.fn(), ms: Date.now() - t0 }; }
  catch (e) { return { ...c, level: e instanceof Warn ? 'warn' : 'fail', detail: String(e && e.message || e), ms: Date.now() - t0 }; }
}
let results = [];
for (const c of checks) results.push(await run(c));
let retried = [];
if (results.some(r => r.level === 'fail') && RETRY_WAIT_MIN > 0) {
  retried = results.filter(r => r.level === 'fail').map(r => r.name);
  console.log(`${retried.length} check(s) failed; trying them again in ${RETRY_WAIT_MIN} minutes: ${retried.join('; ')}`);
  await new Promise(r => setTimeout(r, RETRY_WAIT_MIN * 60e3));
  results = await Promise.all(results.map(r => (r.level === 'fail' ? run(r) : r)));
}

const fails = results.filter(r => r.level === 'fail'), warns = results.filter(r => r.level === 'warn');
const now = new Date().toISOString();
let prev = {}; try { prev = JSON.parse(await readFile(new URL('../health.json', import.meta.url), 'utf8')); } catch (e) {}
const history = [{ at: now, fails: fails.map(f => f.name), warns: warns.length }].concat(prev.history || []).slice(0, 30);
const report = {
  checked: now, ok: !fails.length, retried,
  summary: fails.length ? `${fails.length} problem(s): ${fails.map(f => f.name).join('; ')}` : warns.length ? `OK, ${warns.length} warning(s)` : 'All OK',
  results: results.map(({ area, name, level, detail, ms }) => ({ area, name, level, detail, ms })),
  history,
};
await writeFile(new URL('../health.json', import.meta.url), JSON.stringify(report, null, 2) + '\n');
// Every warning and failure also goes to logs/health.json, one entry per check, open until a run where it's OK.
updateLog(new URL('../logs/health.json', import.meta.url).pathname, 'health-check',
  results.filter(r => r.level !== 'ok').map(r => ({ source: r.name, level: r.level, error: r.detail })), { emailEvery: Infinity });

// Readable summary on the run's page (linked from GitHub's email)
const icon = { ok: '✅', warn: '⚠️', fail: '❌' };
const md = [`## Creek Peek health check: ${report.summary}`, '', `Checked ${now}${retried.length ? ` (failures retried after ${RETRY_WAIT_MIN} min)` : ''}.`, '',
  '| | Area | Check | Result |', '|---|---|---|---|',
  ...results.map(r => `| ${icon[r.level]} | ${r.area} | ${r.name} | ${String(r.detail).replace(/\|/g, '/')} |`), '',
  'To have Claude look into it: "Check the Creek Peek health report" (health.json in creekpeek-data).'].join('\n');
if (process.env.GITHUB_STEP_SUMMARY) await writeFile(process.env.GITHUB_STEP_SUMMARY, md + '\n', { flag: 'a' });
console.log(md);
for (const w of warns) console.log(`::warning title=${w.area}: ${w.name}::${w.detail}`);
for (const f of fails) console.log(`::error title=${f.area}: ${f.name}::${f.detail}`);
process.exitCode = fails.length ? 1 : 0;
