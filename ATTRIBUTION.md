# Attribution

Earth Under Sail's own source code is released under the MIT licence (see `LICENSE`).
It depends on the data and software below, each under its own terms.

## Data

| Source | Used for | Licence / terms |
|---|---|---|
| [Open-Meteo](https://open-meteo.com/) | Weather and marine API (free, non-commercial tier) | Data under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Free API for non-commercial use only |
| NOAA NCEP GFS (via Open-Meteo) | Wind, gusts, pressure, temperature, precipitation, cloud, visibility | Open data from the U.S. National Weather Service |
| E.U. Copernicus Marine Service (via Open-Meteo) | Waves (Météo-France MFWAM), currents and tides (SMOC), sea surface temperature | Generated using E.U. Copernicus Marine Service Information; https://doi.org/10.48670/moi-00017, https://doi.org/10.48670/moi-00016 |
| ECMWF (via Open-Meteo) | Wave forecasts (WAM); the ERA5 reanalysis, which supplies the wind for sailing in the past (back to 1940) | CC BY 4.0; ERA5 generated using Copernicus Climate Change Service information, https://doi.org/10.24381/cds.adbb2d47 |
| NOAA NCEP GFS, served by [PacIOOS](https://www.pacioos.hawaii.edu/) (dataset `ncep_global` on its ERDDAP server) | The wind drawn over the map: one half-degree grid of the whole globe every three hours, so that every zoom level shows the same wind | The model output is open data from the U.S. National Weather Service. The dataset's own licence says it "may be used and redistributed for free" (and carries no warranty). Its acknowledgement: the Pacific Islands Ocean Observing System (PacIOOS) is funded through NOAA as a Regional Association within the U.S. Integrated Ocean Observing System (IOOS), and is coordinated by the University of Hawaii School of Ocean and Earth Science and Technology (SOEST) |
| NCEP/NCAR Reanalysis 1, long-term monthly means 1991 to 2020 of the 10 m wind, from the [NOAA Physical Sciences Laboratory](https://psl.noaa.gov/data/gridded/data.ncep.reanalysis.html), Boulder, Colorado | "Wind: typical for the season", and what a voyage sails on in when no more real weather can be had. Averaged onto a 5 degree grid and shipped with the app (`src/data/windClimateData.ts`, made by `scripts/build-wind-climate.mjs`) | Public domain (U.S. Government work; PSL lists no usage restrictions and asks to be acknowledged). The reanalysis is described in Kalnay et al., "The NCEP/NCAR 40-Year Reanalysis Project", Bulletin of the American Meteorological Society, 1996 |
| [OpenStreetMap](https://www.openstreetmap.org/copyright) | Map data; also the land and water outlines that stop the boat at the shore | © OpenStreetMap contributors, ODbL |
| [OpenFreeMap](https://openfreemap.org/) / [OpenMapTiles](https://openmaptiles.org/) | Hosted vector map tiles and styles | Free to use with attribution |
| [Natural Earth](https://www.naturalearthdata.com/) | Low-zoom map data (inside the tiles) | Public domain |

Weather and ocean values shown in Earth Under Sail are interpolated in space and time
from the model data above, so they are modified from the originals. They are
model output, not observations, and must not be used for real navigation.

The "typical" wind is further from the original still: the monthly averages
are real, but the weather that comes and goes on top of them is made up by
the app, sized so that the wind's average speed comes out about right.

The app talks to these services straight from the browser: Open-Meteo (the
conditions at a point, and the boat's weather), PacIOOS (the wind drawn over
the map) and OpenFreeMap (map tiles). Each sees the requests the browser
makes: the places and times asked about, and the internet address they come
from. Nothing else is sent, and the app has no server of its own.

## Software

| Library | Licence |
|---|---|
| [MapLibre GL JS](https://maplibre.org/) | BSD 3-Clause |
| [three.js](https://threejs.org/) | MIT |
| [Vite](https://vite.dev/), [Vitest](https://vitest.dev/), [TypeScript](https://www.typescriptlang.org/) (development only) | MIT / Apache 2.0 |

## Reference material

Boat dimensions are published facts about real designs and are cited next to
each boat definition in `src/sim/boat/boats/`. Performance targets are noted
in each boat's test file with their sources. Only a few figures from any
source are quoted, as targets. No third-party performance table, diagram or
document is redistributed.

| Boat in Earth Under Sail | Dimensions modelled on | Where the figures come from |
|---|---|---|
| Lateen dinghy | Sunfish | Published class specifications. No performance table is published for the class; its targets are reasoned bounds |
| Cruising sloop | Contessa 32 | Specifications as listed by [sailboatdata.com](https://sailboatdata.com/sailboat/contessa-32) and [Wikipedia](https://en.wikipedia.org/wiki/Contessa_32). Performance checked against the speed predictions on a 2026 ORC Club rating certificate for the class, published by the [Offshore Racing Congress](https://data.orc.org/) (reference 05180004TW5): calculated by the rating office, not timed |
| Cruising catamaran | Lagoon 380 | The builder's owner's manual (dimensions, sail areas, reefing table) and the builder's speed diagram of December 2002, used as a ceiling. Both are the builder's copyrighted documents: they were consulted, and are not included here |
| Viking longship | The Skuldelev 2 longship (found in Roskilde Fjord, built near Dublin in 1042), as reconstructed full size by the [Viking Ship Museum](https://www.vikingeskibsmuseet.dk/en/) in Roskilde | The museum's published specification of its reconstruction (dimensions, weights, sail area, oars) and its accounts of the ship's sea trials and of the ship's voyages to Dublin and back in 2007 and 2008 (speeds under sail and oars, rowing into the wind with the mast up and down, the time taken to lower the mast), with its figures for its smaller reconstructions (speeds under oars, how close they lie to the wind, and what it says of tacking). The ship's waterline length, the length of its oars and how close it lies to the wind are not published and are this project's estimates. The speed under oars is set for a trained crew and is higher than the museum's volunteer crews were timed at: see the note below |
| Elizabethan galleon | The 1973 sailing replica of the Golden Hinde | Dimensions and total sail area from the [National Historic Ships register](https://www.nationalhistoricships.org.uk/register/2589/golden-hinde) and [Wikipedia](https://en.wikipedia.org/wiki/Golden_Hinde_(1973)). No figures are published for its individual sails or its speeds: the division of sail area is this project's estimate |

"Sunfish", "Contessa 32" and "Lagoon 380" are names belonging to those
boats' builders, and "Golden Hinde" is also the name of a museum ship. They
are used here only to say what the numbers are based on. Earth Under Sail is not
connected with or endorsed by any of them, nor by the Viking Ship Museum,
none of whose text, pictures or data is included.

How the simulated boats behave in rough weather draws on published work,
used for its facts and formulas only:

- How often wave crests break, as a function of the steepness of the sea:
  M. L. Banner, A. V. Babanin and I. R. Young, "Breaking Probability for
  Dominant Waves on the Sea Surface", Journal of Physical Oceanography, 2000.
- How close to the wind square-rigged ships sailed, and their leeway: Sam
  Willis, "The Capability of Sailing Warships, Part 1: Windward
  Performance", The Northern Mariner, 2003.
- The drag of a flapping sail is taken as that of a fluttering flag, from
  published wind-tunnel measurements (a drag coefficient of about 0.2).
- When cruising crews reef (wind speed, heel and helm) follows general
  guidance in the sailing press and, for the catamaran, its builder's table.
- How long rowers can keep up a given effort, and how they recover, follows
  the "critical power" model of exercise physiology (reviewed by D. C. Poole
  and others, "Critical Power: An Important Fatigue Threshold in Exercise
  Physiology", Medicine and Science in Sports and Exercise, 2016), with the
  recovery rate of P. F. Skiba and others, "Modeling the Expenditure and
  Reconstitution of Work Capacity above Critical Power", same journal, 2012.
  The figures for one rower are of the size measured on rowing machines;
  nobody has measured a rower aboard a Viking ship.
- How fast a longship was rowed, and how fast one sails at best, are not
  settled, and the sources disagree. Besides the Viking Ship Museum's timed
  trials, these were consulted for single figures: Wikipedia's articles
  "[Longship](https://en.wikipedia.org/wiki/Longship)" (usual and greatest
  speeds under sail; the beitass, a spar that lets a square sail be set
  closer to the wind) and
  "[Viking ships](https://en.wikipedia.org/wiki/Viking_ships)" (5 to 6 knots
  under oars for the largest ships, which it cites to R. Hall, "The World of
  the Vikings", 2007); the French Wikipedia's entry for a replica of the
  Gokstad ship built in Normandy (5 knots under oars); the published
  specification of the 35 m reconstruction Draken Harald Hårfagre (14 knots
  at best under sail); and the Trireme Trust's account of the trials of its
  reconstructed Greek trireme (speeds kept up under oars).
- Where the water's push acts on a flat plate held at an angle to a
  stream, used for where a long keel grips when a ship is stopped, drifting
  or going astern: Lord Rayleigh, "On the Resistance of Fluids",
  Philosophical Magazine, 1876 (the formula only).
- How close a Viking ship's square sail lies to the wind, measured by
  satellite tracking of a reconstructed coaster: C. Palmer, "Windward Sailing
  Capabilities of Ancient Vessels", International Journal of Nautical
  Archaeology 38.2, 2009, https://doi.org/10.1111/j.1095-9270.2008.00208.x.

The position of the sun (used for day and night in the sailing view) is
computed with the standard low-precision formulas of the Astronomical
Almanac.

## Inspiration

The idea of sailing on a world map comes from [VibeSail](https://vibesail.com/),
and the drifting-streak picture of wind and currents from
[earth.nullschool.net](https://earth.nullschool.net/). No code, artwork or
text from either is used. (That site draws NOAA's GFS and WAVEWATCH III
models and the OSCAR and Copernicus ocean currents, from files it prepares
on its own servers; Earth Under Sail does not use those files.)
