# NOAA forecast saver

NOAA's free river-forecast service (api.water.noaa.gov) has been dropping its **10-day** forecasts for most of the day: they're there overnight and early morning, then empty from about 9 AM Eastern into the evening (first seen Nov 30, 2026). The 18-hour forecast and current flows aren't affected.

So this repository saves them while they're available:

- **`.github/workflows/save-forecasts.yml`** runs four times a night and early morning (about 12:37, 3:37, 6:37 and 8:07 AM Eastern) and has a **Run workflow** button on the Actions tab.
- **`scripts/save-forecasts.mjs`** asks NOAA for each river's 10-day forecast, the same way the app does, and writes **`forecasts.json`**. A river NOAA has nothing for keeps its last good forecast for up to 48 hours.
- **`forecast-reaches.json`** is the list of NOAA reaches for every river in the Creek Peek list (dam rivers are left out, as in the app). Claude regenerates it with `waters.json` whenever waters are added or renamed.

The app reads forecasts.json only when NOAA's own answer is empty (from version 2.1). Each run's summary on the Actions tab shows how many rivers got a new forecast, how many kept an earlier one, and how many have none.

Nothing here needs a secret or a token.
