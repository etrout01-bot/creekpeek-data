// Creek Peek: save NOAA's 10-day river forecasts while they're available (runs from .github/workflows/save-forecasts.yml).
//
// Why: NOAA's public API (api.water.noaa.gov) only serves each 10-day National Water Model run ("medium range")
// for an hour or so after it's posted, then comes back empty (seen since Nov 30, 2026). NOAA makes a run four
// times a day (00Z, 06Z, 12Z, 18Z). This job runs every hour, catches each run while it's there, and keeps the
// newest one for every river in the Creek Peek list in forecasts.json, which the app falls back on.
//
// Light on NOAA: each hour it first asks about 3 sample rivers. Only when NOAA has a newer run than the newest one
// saved does it ask for every river (one request each, a second only when the blend is empty, four at a time with
// a short pause). Most hours that's 3 to 6 small requests and no change to forecasts.json.
// FULL=1 (or "Run workflow" with "Ask for every river" ticked) skips the sample check.
//
// Reads the same series the app reads (index.html nwmMedium): medium_range_blend, else medium_range (its mean or
// series, else the average of the ensemble members).
//
// forecasts.json: { made, ok, kept, missing, reaches: { "<reach>": { ref, src, at, t0, dt, q } } }
//   ref = NOAA's run time; at = when this job got it; t0 = first forecast hour (ms); dt = hours between values;
//   q = flows in cfs, 3 significant digits. A river NOAA has nothing for keeps its previous forecast for up to
//   48 hours (then it's dropped), so the app always gets the newest one that exists.

import { readFile, writeFile } from 'node:fs/promises';
import { updateLog } from './job-log.mjs';

// Problems go to logs/forecasts.json (an empty NOAA answer is normal, not a problem; a crash of this job is).
// A clean run closes any open entry; with nothing open, the log isn't touched.
const LOG = process.env.LOG || 'logs/forecasts.json';
let crashed = false;
const crash = e => { crashed = true; try { updateLog(LOG, 'save-forecasts', [{ source: 'job', level: 'fail', error: e && e.message || String(e) }], { emailEvery: 0 }); } catch (x) {} console.error(e); process.exit(1); };
process.on('uncaughtException', crash);
process.on('unhandledRejection', crash);
process.on('exit', code => { if (!crashed && code === 0) try { updateLog(LOG, 'save-forecasts', []); } catch (x) {} });

const KEEP_H = 48, PARALLEL = 4, PAUSE_MS = 150;
const UA = { 'User-Agent': 'CreekPeek forecast saver (github.com/etrout01-bot/creekpeek-data)', Accept: 'application/json' };
const nwps = (reach, series) => `https://api.water.noaa.gov/nwps/v1/reaches/${reach}/streamflow?series=${series}`;
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function get(url) {
  for (let i = 0; i < 2; i++) {
    try {
      const res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(30e3) });
      if (res.ok) return res.json();
      if (res.status === 404) return null;
    } catch (e) { /* retry once */ }
    await sleep(2000);
  }
  return null;
}
const pts = s => ((s && s.data) || []).map(d => [Date.parse(d.validTime), d.flow]).filter(p => isFinite(p[0]) && p[1] != null && p[1] >= 0);

async function medium(reach) {
  const b = await get(nwps(reach, 'medium_range_blend')), bs = b && b.mediumRangeBlend, s0 = bs && (bs.series || bs.mean);
  const bp = pts(s0);
  if (bp.length > 1) return { src: 'blend', ref: s0.referenceTime || null, p: bp };
  const m = await get(nwps(reach, 'medium_range')), mr = (m && m.mediumRange) || {};
  const one = mr.mean || mr.series, mp = pts(one);
  if (mp.length > 1) return { src: 'medium range', ref: one.referenceTime || null, p: mp };
  const sum = new Map(); let ref = null;
  for (const [k, v] of Object.entries(mr)) if (/^member/.test(k)) { ref = ref || (v && v.referenceTime) || null; for (const [t, q] of pts(v)) { const a = sum.get(t) || [0, 0]; a[0] += q; a[1]++; sum.set(t, a); } }
  const avg = [...sum].map(([t, [q, n]]) => [t, q / n]).sort((a, b) => a[0] - b[0]);
  return avg.length > 1 ? { src: 'members', ref, p: avg } : null;
}

// Evenly spaced hours (NOAA's are) → { t0, dt, q }; uneven → hourly, filling gaps with the value before.
function compact(p) {
  const t0 = p[0][0], dt = Math.max(1, Math.round((p[1][0] - p[0][0]) / 3600e3));
  const n = Math.round((p[p.length - 1][0] - t0) / (dt * 3600e3)) + 1, by = new Map(p.map(([t, q]) => [Math.round((t - t0) / 3600e3), q]));
  const q = []; let last = p[0][1];
  for (let i = 0; i < n; i++) { const v = by.get(i * dt); if (v != null) last = v; q.push(+(+last).toPrecision(3)); }
  return { t0, dt, q };
}

const list = JSON.parse(await readFile('forecast-reaches.json', 'utf8')).reaches;
let old = {}; try { old = JSON.parse(await readFile('forecasts.json', 'utf8')).reaches || {}; } catch (e) {}
const now = Date.now(), out = {}, reaches = Object.keys(list);
let ok = 0, kept = 0, missing = 0, i = 0;

// Is there a NOAA run newer than the newest one saved? Ask about a few sample rivers first.
const refMs = x => Date.parse((x && x.ref) || '') || 0;
const savedNewest = Math.max(0, ...Object.values(old).map(refMs));
if (process.env.FULL !== '1' && process.env.FULL !== 'true' && savedNewest) {
  const probe = [];
  for (const r of reaches.slice(0, 3)) { probe.push(await medium(r).catch(() => null)); await sleep(PAUSE_MS); }
  const got = probe.filter(Boolean), noaaNewest = Math.max(0, ...got.map(refMs));
  const stamp = t => t ? new Date(t).toISOString().slice(0, 13) + 'Z' : 'none';
  if (!got.length || noaaNewest <= savedNewest) {
    const why = got.length ? `NOAA's newest run (${stamp(noaaNewest)}) is already saved` : 'NOAA has no 10-day forecast right now';
    console.log(`${why}; saved copy is NOAA's ${stamp(savedNewest)} run. Nothing to do.`);
    if (process.env.GITHUB_STEP_SUMMARY) await writeFile(process.env.GITHUB_STEP_SUMMARY,
      `### NOAA 10-day forecasts\n\n${why}. Saved copy: NOAA's ${stamp(savedNewest)} run. forecasts.json not changed.\n`, { flag: 'a' });
    process.exit(0);
  }
  console.log(`NOAA has a newer run (${stamp(noaaNewest)}, saved: ${stamp(savedNewest)}). Asking for every river.`);
}

async function worker() {
  while (i < reaches.length) {
    const r = reaches[i++];
    const got = await medium(r).catch(() => null);
    if (got) { out[r] = { ref: got.ref, src: got.src, at: now, ...compact(got.p) }; ok++; }
    else if (old[r] && now - old[r].at < KEEP_H * 3600e3) { out[r] = old[r]; kept++; }
    else missing++;
    await sleep(PAUSE_MS);
  }
}
await Promise.all(Array.from({ length: PARALLEL }, worker));

const sorted = Object.fromEntries(Object.keys(out).sort((a, b) => a - b).map(k => [k, out[k]]));
await writeFile('forecasts.json', JSON.stringify({ made: new Date(now).toISOString(), ok, kept, missing, reaches: sorted }) + '\n');
const refs = [...new Set(Object.values(out).filter(x => x.at === now).map(x => x.ref))].join(', ') || 'none';

// forecast-runs.json: one line per NOAA run, saying when this job first got it. Builds a record of when NOAA's API
// actually serves each run, to tune the schedule later. Only written when there's a new run (no extra commits).
// { runs: [{ run, seen, after_h, rivers, src, checks }] }  run = NOAA's run time, seen = when this job got it,
// after_h = hours between the two, checks = 'hourly' (this job) or 'few a day' (seeded from the old schedule).
const newRuns = Object.values(out).filter(x => x.at === now && x.ref);
if (newRuns.length) {
  const run = newRuns.map(x => x.ref).sort().at(-1);
  let log = { runs: [] }; try { log = JSON.parse(await readFile('forecast-runs.json', 'utf8')); } catch (e) {}
  if (!log.runs.some(x => x.run === run)) {
    log.runs.push({ run, seen: new Date(now).toISOString().slice(0, 16) + 'Z', after_h: +((now - Date.parse(run)) / 3600e3).toFixed(1),
      rivers: newRuns.filter(x => x.ref === run).length, src: newRuns.find(x => x.ref === run).src, checks: 'hourly' });
    log.runs = log.runs.sort((a, b) => a.run.localeCompare(b.run)).slice(-240);   // about 60 days
    log.about = "When Creek Peek's save-forecasts job first got each NOAA 10-day run. See FORECASTS.md.";
    await writeFile('forecast-runs.json', JSON.stringify({ about: log.about, runs: log.runs }, null, 0).replace(/\},\{/g, '},\n{') + '\n');
  }
}
console.log(`${reaches.length} rivers' NOAA reaches: ${ok} new forecasts (NOAA run ${refs}), ${kept} kept from earlier runs, ${missing} with none.`);
if (process.env.GITHUB_STEP_SUMMARY) await writeFile(process.env.GITHUB_STEP_SUMMARY,
  `### NOAA 10-day forecasts\n\n| New | Kept from earlier | None |\n|---|---|---|\n| ${ok} | ${kept} | ${missing} |\n\nNOAA run: ${refs}\n`, { flag: 'a' });
