# Amtrak Daylight Map

A prototype for Electric Relaxation: explore sunlight along actual Amtrak tracks, choose travel directions and trains, and scrub through the year. Everything runs in the visitor's browser. No database, paid map API, accounts, or application server is needed.

## Quick start

Install Node.js 24 LTS. Python 3 is only needed when refreshing schedules.

```sh
npm ci
npm run dev
```

Map controls: drag to pan, double-click to zoom at the cursor, and pinch with two fingers on a touchscreen or trackpad to zoom around the gesture. Escape clears the focused route and station. Zoom stays between 1× and 8×; the reset button returns to the national view.

Open the local URL printed in the terminal. The map is available at `/` and `/amtrak-map`. To check it:

```sh
npm test
npm run typecheck
npm run build
```

The normal build produces a portable static site in `dist/client`. `.openai/hosting.json` identifies the private Sites preview; it contains no secrets.

## Why this stack

| Choice | Reason |
| --- | --- |
| TypeScript + React | Common tooling, clear data types, straightforward interactive controls. |
| Vite/Vinext static export | The Sites starter's build tool; the deployed app is just HTML, CSS, JavaScript, and JSON. No server framework must run in production. |
| Canvas + D3 geographic projection | Draw tens of thousands of short colored track segments without thousands of DOM elements or paid map tiles. |
| SunCalc | Calculates solar altitude at each position and passage time. Version 2 returns degrees. |
| Python standard library | Downloads and compiles GTFS without Python package setup. |
| Cloudflare Workers Static Assets | Fits the existing Cloudflare domain and isolates this app under `/amtrak-map`. Static asset requests are free. |

## Interface decisions

| Open question | Options considered | Recommendation implemented |
| --- | --- | --- |
| Station names | All labels, zoom-dependent labels, hover/tap | Dots with names on hover/tap; selecting a station in the route panel highlights and labels it. The panel is the keyboard-accessible alternative to the canvas. |
| Route names | Labels on every line, a color legend, a route list | A route list and map tooltips. Colors remain reserved for sunlight. Select a route for its train picker and stop timetable. |
| Overlapping tracks | Parallel offset lines, alternating stripes, focus selection | Focus selection: the selected route is drawn on top and other routes fade. At shared track, the tooltip lists nearby routes. Parallel offsets add geographic ambiguity and crowd the Northeast at national scale. |
| Control placement | Floating panels, fixed sidebar, a single mobile drawer | Desktop sidebar for routes and trains; bottom date controls. On mobile the map comes first, the route panel sits below, and date controls stay at the bottom while scrolling. |
| Schedule refresh | Live requests from every browser, server database, scheduled static rebuild | Download weekly, validate, rebuild, deploy. A failed update leaves the last successful deployment running. |

## Data and calculation

- Source: [Amtrak's official GTFS feed](https://content.amtrak.com/content/gtfs/GTFS.zip). Current snapshot version and validity dates are stored in `public/data/amtrak.json` and shown in map information.
- Includes 47 Amtrak-operated rail routes, including Gold Runner from its separate official GTFS feed. Excludes Thruway buses and independently operated commuter services; the separate VIA-operated Maple Leaf portion is not included.
- Track shapes are simplified with a small geographic tolerance (roughly 80 m in latitude), retaining rail alignment rather than connecting station dots. A uniform maximum 2 km sampling interval fills long geometry gaps for smooth color changes.
- Station times use each feed’s agency timezone (America/New_York for Amtrak, America/Los_Angeles for Gold Runner), not each station's local clock. The service-day epoch follows the GTFS noon-minus-12-hours rule so DST transitions and times above 24:00 remain valid. Station labels are converted to the station's timezone and show the local calendar date.
- Movement is interpolated by track distance from departure at one stop to arrival at the next. Dwell is excluded from travel time. This is an estimate of passage time, not live train location.
- Daylight is solar altitude >= 0 degrees. Twilight is -6 to 0 degrees. Colors blend continuously through twilight and the first 6 degrees above the horizon. Terrain, cloud, tunnels, and train delays are not modeled.
- Today and future dates use the selected day's service calendar and exceptions. For past dates, the map advances the timetable lookup by 52 weeks at a time until it reaches today or later. This preserves weekdays. Stop dates, time zones and sunlight calculations always use the selected date. When no train runs on the lookup date or the feed ends earlier, the map uses a representative timetable. The sidebar labels estimates.
- Directions use one consistent axis per named route, inferred from its longest endpoint span. Floridian and Texas Eagle use east/west. All paths in the chosen directions stay visible as dates change. Within the published schedule, sections without a running train are gray. Outside coverage the map keeps the daylight estimate. On shared track, scheduled service takes priority over estimates and inactive paths. Selecting a train brings it to the front and fades other trains.
- Published shapes are checked against scheduled stops. Missing or truncated shapes can reuse validated Amtrak track segments between the same stations. These trips are marked with `geometryMethod: "reused-segments"`; this assumes the same track alignment between those stations. The updated snapshot corrects 65 reversed-shape trips and reconstructs 148 trips from validated rail segments, with zero omissions. All 47 routes have both directions. Matching now considers the full ordered stop sequence, including repeated locations such as the Floridian’s Tampa excursion. Exact per-route audit counts and feed metadata are in snapshot metadata.
- [US Atlas](https://github.com/topojson/us-atlas) supplies Census-derived state outlines. This is a contiguous-US map; Canadian terminal extensions are drawn beyond the US boundary without a Canadian basemap.

Refresh manually:

```sh
npm run data:update
npm test
npm run build:cloudflare
```

For reproducible offline import: `python3 scripts/update-data.py --zip /path/to/GTFS.zip --gold-zip /path/to/GRGTFS.zip`. Both feeds are refreshed by `data:update` and the weekly workflow. Gold Runner’s [developer page](https://goldrunner.com/developer-resources/) documents its separate feed; its [published ZIP](https://d34tiw64n5z4oh.cloudfront.net/wp-content/uploads/GRGTFS.zip) is imported with namespaced identifiers to avoid collisions. The importer records each source SHA-256, timestamp, validity, omissions, and recovery counts. It audits every source train and both directions of every route, then writes the new snapshot atomically after validation. Missing direction coverage fails the update rather than silently removing a direction. Keep the downloaded ZIP if you need to reproduce a historical snapshot exactly.

## Put it at electricrelaxation.com/amtrak-map

Your existing website stays with its current host. DNS cannot route an individual URL path; a Cloudflare Worker route does that. The prepared configuration intercepts only these paths:

- `electricrelaxation.com/amtrak-map`
- `electricrelaxation.com/amtrak-map/*`

All JavaScript, CSS, and map data for this deployment live under `/amtrak-map/`, avoiding root-level file conflicts with your existing website.

1. In Cloudflare, verify the domain uses Cloudflare nameservers and the existing website's DNS record is **proxied** (orange cloud). Keep its existing origin target. Registering a domain at Cloudflare alone is not the same as enabling proxying for the website record.
2. From this project folder run `npx wrangler login` and sign in to the Cloudflare account that owns the domain.
3. Run `npm run build:cloudflare`. This creates `dist-cloudflare` and verifies the mounted asset URLs.
4. Run `npm run deploy:cloudflare`. This publishes the app and installs the two explicit routes from `wrangler.cloudflare.jsonc`. It does not replace the website's DNS destination. Review any pre-existing Worker on these same paths before running this command.
5. Open `https://electricrelaxation.com/amtrak-map/` and confirm both the map and the original homepage work.

**This account connection and custom-domain deployment have not been performed by Codex.** The private Sites preview is a separate deployment. Cloudflare's prepared configuration is available for your account once you sign in.

[Cloudflare path-based static assets](https://developers.cloudflare.com/workers/static-assets/routing/advanced/serving-a-subdirectory/) · [Cloudflare static asset pricing and limits](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/)

## Weekly schedule updates

The included `.github/workflows/refresh-and-deploy.yml` runs on Mondays and can also run manually after you put the **contents of this `web` folder at the root of your own GitHub repository**. It refreshes GTFS, runs checks, builds the mounted site, and keeps a downloadable artifact. Deployment activates when you add the `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` repository secrets. Use a token scoped to this Cloudflare account and domain with Workers Scripts Edit and Workers Routes Edit; add Zone Read if required for zone discovery. Do not put tokens in source files. Without secrets it only builds the artifact. GitHub runner allowances depend on your account and repository type.

This workflow is prepared, not active in the private Sites source repository. The hosted map has its own weekly refresh task. Run the importer from the latest published source so each refresh carries its history forward. Run the tests and type check, commit the validated data with a descriptive message, and publish the static build to the same Site. On failure, keep the previous publication and report the error.

The importer keeps dated editions for the calendar year to date, at least the preceding 90 days, and all future service in the newest feed. The map only loads the latest edition so scrubbing past dates requires no archive downloads. The weekly refresh continues to save earlier published timetables for possible future use.

## Validation and prototype limits

Tests cover degree units and solar position, DST, overnight and dwell interpolation, calendar exceptions, seasonal fallback, direction filtering, and integrity of every imported trip. Production exports and mounted asset paths are checked. No browser interaction, visual, or real-device performance QA has been performed. Optional WebMCP tools are feature-detected (`configure_daylight_map`, `read_daylight_map`); no supported live WebMCP validation context was available, so those tools are unverified. The map works without them.

For future refinement, prioritize real-device testing, overlapping-route comparison at high zoom, and checking reconstructed track paths against service advisories. This is an unofficial planning aid; check Amtrak before booking.

Station labels include state or Canadian province abbreviations. During feed import,
`scripts/station-regions.mjs` resolves US stations against the Census boundaries in
`us-atlas`; explicit overrides cover Canadian stations and Quantico's simplified
coastline ([Amtrak station details](https://www.amtrak.com/stations/qan)). An unresolved
station stops the refresh before it replaces the existing data. Node dependencies
must be installed before running the Python importer.

Scroll over the map to zoom toward the pointer (up to zoom in, down to zoom out).
Mouse-wheel zoom uses a gentler rate than trackpad pinch; scrolling the sidebar
continues to scroll its route or station list.
