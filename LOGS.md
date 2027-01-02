# Problem logs (logs/)

Each Creek Peek background job writes the problems it runs into to its own file, so one place shows what has gone wrong and for how long. The app never reads these files.

| File | Written by | What's logged |
|---|---|---|
| `logs/stocking.json` | Update stocking data | Each NC Wildlife source that couldn't be read (schedule PDF, Delayed Harvest page, recently stocked list) |
| `logs/forecasts.json` | Save NOAA forecasts | The job stopping with an error (an empty NOAA answer is normal and isn't logged) |
| `logs/health.json` | Health check | Every warning and failure, one entry per check |

Each problem is one entry: `source`, `level` (`fail` or `warn`), the latest `error`, `first` and `last` time seen (UTC), how many `runs` saw it, `emailed` if it triggered an email, and `resolved` once a run no longer sees it. Entries are kept 90 days. Only problems are written, so a clean run with nothing open changes nothing and makes no commit.

**When GitHub emails** (from Jan 2, 2027):
- **Update stocking data:** only when a source has failed for more than a day, then once a day while it lasts. A one-off outage or "403" that clears by the next run is logged, not emailed. From January through March a missing Hatchery Supported schedule is only a warning, because NC Wildlife takes the old season's schedule down before posting the new one (gone Jan 1, 2027; the 2026 one came out Jan 27, 2026).
- **Save NOAA forecasts:** when the job itself stops with an error.
- **Health check:** unchanged (a failure on a check and its retry 20 minutes later). Its "Background job problems (logs/)" line lists every open problem in the other two logs, as a warning.

To have Claude look into it: "Check the Creek Peek logs" (logs/ in creekpeek-data).
