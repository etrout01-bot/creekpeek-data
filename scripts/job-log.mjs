// Problem log for Creek Peek's background jobs: logs/<job>.json, one file per job so jobs never edit the same file.
// Each problem is one entry, kept open while it lasts and closed ("resolved") on the first run without it:
//   { source, level: 'fail' | 'warn', error, first, last, runs, emailed?, resolved? }
// Only problems are written: a run with nothing wrong and nothing to close leaves the file untouched (no commit).
// Entries are kept 90 days after their last sighting. The app never reads these files.
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname } from 'node:path';

const KEEP_DAYS = 90;
const DAY = 864e5;

export function readLog(file) {
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch (e) { return { entries: [] }; }
}

// problems: [{ source, level, error }] found on this run. Returns the open entries (after the update) and whether
// the file changed. emailEvery (ms): for 'fail' entries, set `email: true` on the open entry when it has lasted that
// long since its first sighting or its last email; the caller then fails the run so GitHub sends one email.
export function updateLog(file, job, problems, { now = new Date(), emailEvery = DAY } = {}) {
  const log = readLog(file), t = now.toISOString(), entries = log.entries || [];
  let changed = false;
  const open = e => !e.resolved;
  for (const p of problems) {
    const e = entries.find(x => open(x) && x.source === p.source);
    if (e) {
      e.last = t; e.runs = (e.runs || 1) + 1; e.error = String(p.error).slice(0, 300);
      if (p.level === 'fail') e.level = 'fail';
    } else {
      entries.push({ source: p.source, level: p.level, error: String(p.error).slice(0, 300), first: t, last: t, runs: 1 });
    }
    changed = true;
  }
  for (const e of entries.filter(open)) {
    if (!problems.some(p => p.source === e.source)) { e.resolved = t; changed = true; }
  }
  const email = [];
  for (const e of entries.filter(open)) {
    const since = Date.parse(e.emailed || e.first);
    if (e.level === 'fail' && now - since >= emailEvery) { e.emailed = t; email.push(e); changed = true; }
  }
  const keep = entries.filter(e => now - Date.parse(e.last) <= KEEP_DAYS * DAY)
    .sort((a, b) => b.first.localeCompare(a.first));
  if (keep.length !== entries.length) changed = true;
  if (changed) {
    if (!existsSync(dirname(file))) mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ job, about: 'Problems seen by this Creek Peek job (open until a run without them). See LOGS.md.', entries: keep }, null, 1) + '\n');
  }
  return { open: keep.filter(open), email, changed };
}
