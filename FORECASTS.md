# NOAA forecast saver

NOAA's free river-forecast service (api.water.noaa.gov) only serves each **10-day** forecast run for an hour or so after it's posted, then comes back empty (first seen Nov 30, 2026). NOAA makes a new run four times a day (00Z, 06Z, 12Z and 18Z), and each one shows up in the API about 7 to 8 hours later. The 18-hour forecast and current flows aren't affected.

So this repository saves them while they're available:

- **`.github/workflows/save-forecasts.yml`** runs every hour (at :41) and has a **Run workflow** button on the Actions tab (tick "Ask for every river" to skip the sample check).
- **`scripts/save-forecasts.mjs`** first asks NOAA about 3 sample rivers. If NOAA has a newer run than the one saved, it asks for every river's 10-day forecast, the same way the app does, and writes **`forecasts.json`**. Otherwise it changes nothing, so most hours cost NOAA only 3 to 6 small requests and make no commit. A river NOAA has nothing for keeps its last good forecast for up to 48 hours.
- **`forecast-reaches.json`** is the list of NOAA reaches for every river in the Creek Peek list (dam rivers are left out, as in the app). Claude regenerates it with `waters.json` whenever waters are added or renamed.

The app reads forecasts.json only when NOAA's own answer is empty (from version 2.1). Each run's summary on the Actions tab says whether NOAA had a new run, and if so how many rivers got a new forecast, how many kept an earlier one, and how many have none. **`forecast-runs.json`** is a log with one line per NOAA run: the run time (`run`), when this job first got it (`seen`, UTC), the hours between (`after_h`), and how it was checked (`hourly`, or `few a day` for runs before Dec 22, 2026, seeded from the old schedule, which caught only the 00Z and 06Z runs on most days). It's written only when there's a new run and keeps about 60 days. Use it to tune the schedule: if NOAA's timing is steady, the job could check every 15 minutes in just the four windows instead of every hour.

The health check warns if a NOAA run from the last 3 days never got logged, and if the newest saved run is more than 20 hours old (two NOAA runs missed in a row).

Nothing here needs a secret or a token.
