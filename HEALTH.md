# Health check

Every 8 hours (about 5:23 AM, 1:23 PM and 9:23 PM Eastern) GitHub runs `scripts/health-check.mjs`
(`.github/workflows/health-check.yml`). It calls the same services the app uses for a few sample rivers
and writes the results to `health.json`.

## What it checks

| Area | Check | Email? |
|---|---|---|
| USGS | Latest flow at 3 sample gauges (Tuckasegee, Davidson, Oconaluftee) | Only if **none** is reporting |
| USGS | Gauge details, normal flows (Low/Normal/High colors), sensor readings | Yes (sensors: warning) |
| NOAA | Modeled flow now (Raven Fork, Deep Creek) | Yes |
| NOAA | 18-hour and 10-day flow forecasts | 18-hour: yes if empty for every sample river. 10-day: OK while the saved copy is recent (NOAA is empty most of the day), warning if it's over 20 hours old, yes if it's missing |
| NOAA | Official NWS forecast for the Tuckasegee | Warning only (the app falls back to the model) |
| NWS | Weather: hourly, daily (Next 3 days, trip weather) and rain amounts | Yes |
| Rain | Rain that fell (NWS River Forecast Centers, observed): official radar + rain-gauge totals for the last 24 h and 3 days; planned as the app's main rain source in 3.0 | Warning only |
| Rain | Rain that fell (Iowa State Mesonet): the app's source in 2.1; asked one year at a time when the dates cross Jan 1 (its service returns nothing for ranges that do), one retry after 5 s | Warning only |
| Data | stocking.json updated in the last 30 hours, sources OK | Yes if stale (sources: warning) |
| Data | partners.json loads, logos exist | Yes (logos: warning) |
| Website | creekpeek.netlify.app up, sw.js version matches, Privacy/Support/Chart files load | Yes |
| Website | Old address still points to Creek Peek | Warning only |
| App Store | iPhone app listing and its version | Warning only |

A failure is tried again 20 minutes later, so a short NOAA or USGS hiccup doesn't send an email.
Warnings show on the run page and in health.json but don't send an email.

## When you get an email

GitHub sends "Run failed: Health check" to the account that last changed the workflow file. The email links
to the run; its summary table lists each check with ✅, ⚠️ or ❌ and what went wrong.

To have Claude look into it, say "Check the Creek Peek health report". Claude reads
`https://raw.githubusercontent.com/etrout01-bot/creekpeek-data/main/health.json`, which keeps the latest results
and a history of the last 30 runs.

Emails need GitHub's Actions notifications on: github.com › Settings › Notifications › System › Actions ›
"Only notify for failed workflows", with Email checked.

## Run it by hand

Actions tab › Health check › Run workflow.
