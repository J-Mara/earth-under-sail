# Earth Under Sail

A sailing simulator that runs in the browser. You sail a physically simulated boat on a true-scale globe of the Earth, in the wind, waves, currents and tides that are really there at that moment, or were there on any day back to 1940.

- Pick any spot of water on a globe map, read the conditions there, and sail from it.
- Five vessels, each built from published figures for a real one and tuned against what is known of its performance: a 14 ft lateen dinghy, a 32 ft cruising sloop, a 38 ft cruising catamaran, an Elizabethan galleon and a Viking longship with sixty oars.
- Steer and trim by hand, or leave the helm, the sheets and the reefing to the crew and plan a route for them to follow.
- Live weather in real time; past weather at up to 600 times speed; typical seasonal winds or a wind you set yourself, with no network needed for the sailing.
- A world-size setting that shrinks the globe (and nothing else), so an ocean crossing takes an evening.

It is a hobby project, not for profit, and **not for navigation**: the weather is model output, the coastline is approximate, and there is no depth of water.

## Run it

You need [Node.js](https://nodejs.org/) 20.19 or newer (22 or later recommended) and a recent desktop browser with WebGL 2 (current Chrome, Edge, Firefox or Safari).

```bash
git clone https://github.com/J-Mara/earth-under-sail.git
```

```bash
cd earth-under-sail
```

```bash
npm install
```

```bash
npm run dev
```

Then open http://localhost:5173. Nothing else is needed: there is no server, no account and no API key. The app fetches weather and map tiles straight from free public services (see [Data](#data-and-its-limits)), so the computer needs to be online for the map and for real weather.

Other commands:

```bash
npm test           # all tests (283, under half a minute)
npm run typecheck  # TypeScript only
npm run build      # type-check and build the static site into dist/
npm run preview    # serve the built site locally
npm run polar      # write each boat's performance table to reports/
```

The built site in `dist/` is plain static files with relative paths: it can be hosted anywhere, including GitHub Pages (a workflow for that is in `.github/workflows/pages.yml`; it is started by hand, after Pages is switched on in the repository's settings).

## Using it

**Map tab.** Drag and zoom the globe. Click anywhere for the conditions at that point (wind, gusts, waves, swell, current, tide, temperatures) and drag the time slider from a day back to three days ahead. "Show on the map" draws the wind or the surface currents as moving streaks. "Sail from here" puts a boat on the water under the pin. "Add waypoints" plans a route.

**Sail tab.** The boat starts with the crew steering, trimming and reefing, so it is already sailing. Take over as much as you like:

| Key | Does |
|---|---|
| A / D | Steer (or turn the heading being held) |
| W / S | Ease / trim the sheets |
| 1 to 6, 0 | Pick one sail for the sheet and reef keys; 0 for all |
| T | Auto-trim on or off |
| G | Auto-sails on or off (the crew reef and set sails as they see fit) |
| H | Hold the present heading |
| F | Follow the planned route |
| L | Lower or hoist the sails |
| , and . | Reef / shake out a reef |
| K | Spinnaker up or down |
| Q / E | Hold a sail aback (to get out of irons) |
| O / I | Row harder / easier (longship) |
| Y | Lower or raise the mast (longship) |
| X | Drop or weigh the anchor (ties up to the shore if it is close) |
| P | Pause |
| C, B | Change camera; centre the view |
| V | Show the forces on the boat as arrows |
| M | Hide or show the menu |
| R | Start again from the same spot |

Every sail also has its own row on screen: a sheet bar to drag, reef buttons, and hoist or lower. Sailing terms are explained in the app's own tooltips and messages.

**Settings (the card on the right of the Sail tab):**

- **Boat** and **load**.
- **Wind**, one of four sources:
  - *Set by hand*: one steady wind, with sliders. Works offline.
  - *Typical for the season*: the wind that place usually gets at that time of year, from thirty years of records, with weather that comes and goes. Fetches nothing, so time can run fast for as long as you like.
  - *Live, real world*: the present, in real time. A voyage left running carries on while the page is closed, and is caught up when you come back.
  - *Real world, in the past*: any date back to 1940, at up to 600 times speed.
- **World size**: true size, or 2 to 100 times smaller. The boat, the wind and the sea stay exactly as they are; only distances over the map shrink.
- Switches for gusts and wind shifts, waves, day and night, and the wind streaks.

The voyage is saved in the browser as you go, and reopens where you left it.

Things worth trying: beat to windward by hand in the dinghy; take the sloop out in a gale with Auto-sails off, then on; lower every sail on the galleon and turn it with the mizzen or the spritsail alone (turn off heading hold with H first, and brace the sail in by hand); row the longship flat out and watch the crew tire; sail over the North Pole.

## Data and its limits

| What | From | Notes |
|---|---|---|
| Wind, gusts, pressure, temperature at a point | [Open-Meteo](https://open-meteo.com/) forecast API (NOAA GFS) | About 13 km grid, hourly |
| Waves, swell, currents, tides, sea temperature | Open-Meteo marine API (Copernicus Marine, ECMWF) | Waves from late 2021, currents and tides from 2022 |
| Past weather | Open-Meteo archive API (ERA5) | Wind back to 1940 |
| Wind drawn over the map | NOAA GFS grid served by [PacIOOS](https://www.pacioos.hawaii.edu/) | Half-degree grid, three-hourly, December 2022 onwards. Falls back on Open-Meteo |
| Typical seasonal wind | NCEP/NCAR Reanalysis monthly means, NOAA PSL | Shipped with the app; public domain |
| Map, coastline | [OpenFreeMap](https://openfreemap.org/) tiles of [OpenStreetMap](https://www.openstreetmap.org/copyright) data | The same tiles tell the boat where the land is |

**Open-Meteo's free service is for non-commercial use and allows each internet address 10,000 data calls a day** (5,000 an hour, 600 a minute). A "call" is roughly one place asked about. The app is built to stay inside that:

- It keeps its own count of the calls made in the last 24 hours, saved in the browser, and shows it on both tabs. It stops asking at 9,000, and the map overlays stop earlier so that a voyage always has some left.
- If the allowance does run out, the voyage does not stop: it carries on in the typical wind for the season, and says so, until more data can be had.
- Ordinary live sailing uses a few dozen calls an hour. Fast time and small worlds cover the map much faster, so the faster the boat is covering the map, the more widely spaced the points at which its weather is read (from a quarter of a degree up to 15 degrees). Fast voyages therefore see a smoothed version of the real weather.
- The count cannot see calls made from the same internet address by another browser, another device, or another copy of the app (the copy on `localhost` and a hosted copy count separately). If several people share one address, they share the allowance.

If you host a copy for many people, read Open-Meteo's [terms](https://open-meteo.com/en/terms) first: the free service is not meant for that, and every visitor behind one address shares one allowance.

## What is and is not simulated

The physics is a real force model, not a lookup table: sails, keel and rudder are foils with lift, drag and stall; the hull has friction and wave-making resistance; the boat heels, makes leeway, broaches when overpowered and gets stuck in irons. Gusts, wind shifts, waves, breaking crests, currents and tides act on it. Each boat's speeds are checked by tests against published figures where any exist; the comments at the top of each boat's file and of its test set out the evidence. The main known gaps:

- No depth of water, and land heights are invented: the boat floats right up to the shoreline, and an anchor holds anywhere.
- Boats cannot capsize or sink (they are knocked flat and come back up), and the longship cannot be swamped.
- Weather models are coarse (8 to 25 km): no harbour-scale wind, no wind shadow behind land, unreliable tidal streams near coasts. Realism is best offshore.
- No sea ice, no other vessels, no collisions except with land.
- The route follower does not avoid land.
- The galleon's and the longship's figures rest on thin evidence, and the sources for how fast a longship was rowed disagree.

## How the code is laid out

```
src/sim/      The simulation: boats, physics, autopilot, routes, wind and wave models. No browser code.
src/data/     Fetching and caching weather, land outlines, the data-call budget.
src/map/      The globe map and its wind and current overlay (MapLibre GL JS).
src/render/   The 3D sailing view (three.js).
src/ui/       Instruments, controls, the conditions panel.
src/app/      The two screens, keyboard input, saving the voyage.
tests/        Physics, performance of each boat, data handling, routes.
scripts/      One-off tools (packing the seasonal wind averages).
```

A boat is one data file in `src/sim/boat/boats/`. Comments throughout explain the sailing or physics reason for what the code does, in plain language.

## How it was made

Earth Under Sail was built in a little over a week by one person directing [Claude Code](https://claude.com/claude-code), which wrote the code, steered by daily play-testing.

## Licence and credits

The code is under the [MIT licence](LICENSE). The data and libraries it uses have their own terms, listed in [ATTRIBUTION.md](ATTRIBUTION.md) with the sources for every boat's figures. In short: weather data by [Open-Meteo.com](https://open-meteo.com/) (CC BY 4.0, non-commercial use of the free API); map data © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors via OpenFreeMap; NOAA GFS wind grid via PacIOOS; seasonal winds from the NCEP/NCAR Reanalysis (NOAA PSL); [MapLibre GL JS](https://maplibre.org/) and [three.js](https://threejs.org/).

The boats are modelled on real designs but are not connected with or endorsed by their builders, or by any museum. The idea of sailing on a world map came from VibeSail, and the drifting-streak picture of the wind from earth.nullschool.net; no code, artwork or text from either is used.
