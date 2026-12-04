# Running turbol locally

Needs Docker, JDK 21+ and Node 22+ (sbt is optional: `./sbtw` is used if it's missing).

```bash
./run.sh
```

It starts Postgres in Docker, runs `npm ci` when the frontend's dependencies changed, then runs the backend on :8081 and the frontend on :5173. Open http://localhost:5173. Ctrl-C stops everything (`KEEP_DB=1 ./run.sh` leaves Postgres running).

The first start builds the backend, downloads the latest GTG-N nowcast (~15 s) and then the 18-hour GTG forecast (~2 min); both are cached in `var/data/turbulence`.

To run the pieces separately: `docker compose -f dev/docker-compose.yml up -d`, `dev/run-backend.sh`, and `cd frontend && npm run dev`.

## Previewing an EDR model (off by default)

`TURBOL_EDR_MODEL` makes the backend redraw everything (map tiles, the 3D volume, column and point lookups, route analysis, Flight Packs) from a model's "PIREP-calibrated" EDR instead of GTG's raw EDR. It is for looking at a trained model locally; production never sets it, and with it unset nothing changes.

```bash
TURBOL_EDR_MODEL=data-pipeline/models/edr_remap.json ./run.sh
```

- The file is the lookup table exported by `data-pipeline` (`edr_remap.json`: per altitude, remapped EDR for every raw EDR step of 0.005, one table for the nowcast and one for the forecast). A relative path is tried from the directory you start in, then from the repo root. `dev/run-backend.sh` takes the variable the same way.
- It applies to the GTG nowcast and forecast only, not to the coarse global layer. The tables are interpolated between altitudes and held constant above and below the first and last.
- If the file is missing or invalid the backend refuses to start and says why, rather than quietly showing raw EDR.
- The files cached in `var/data/turbulence` stay raw, so there is nothing to re-download when you switch it on or off.
- While it is on, every nowcast and forecast frame id carries a short hash of the model file (`n1767528000m3fa9c2d1`), so tiles and volumes are never mixed with raw ones, or with another model's, in the browser cache or `TURBOL_TILE_DIR`. `GET /api/turbulence/status` has an `edrModel` entry (name, trainedAt) only while a model is on.

To compare with the raw view, restart without the variable (Ctrl-C, then `./run.sh`) and reload the page; the frame ids differ, so the browser cannot show a stale tile of the other kind (the `latest` tiles, cached for a minute, are the one exception: reload after a minute or hard-reload). Running two stacks side by side is not supported by the scripts: the backend port (`dev/conf/install.yml`) and the frontend's API address (`frontend/src/main.ts`) are fixed at 8081.

## Data sources

| What | Source | Notes |
| --- | --- | --- |
| Turbulence now | NOAA GTG-N nowcast via NOMADS (`gtgn/prod`) | every 15 min, 3 km, CONUS, 51 levels |
| Turbulence ahead | NOAA GTG v4 forecast via NOMADS (`dafs/prod`) | hourly cycles, F001-F018, 12 levels fetched by HTTP Range |
| Live aircraft | [adsb.lol](https://api.adsb.lol) | keyless, ODbL; 250 nm circles cached 60 s (180 s for a whole-country view, positions dead-reckoned), throttled to 24 requests/min |
| Basemap | Esri World Light Gray Canvas | keyless |

All of them are free and need no API key. Turbulence coverage is the contiguous US and nearby (the GTG grid).

## Useful endpoints

- `GET /api/turbulence/status`: loaded nowcast and forecast frames (and the EDR model, when one is on)
- `GET /api/turbulence/tiles/{frameId}/{levelFt}/{z}/{x}/{y}.png`: map overlay tiles
- `GET /api/turbulence/volume/{frameId}?step=6`: the 3D view's voxels (rough blocks per level, gzipped JSON)
- `GET /api/turbulence/column/{frameId}?lat=..&lon=..`: EDR and category at every level above a point
- `GET /api/turbulence/point?lat=..&lon=..&alt=..[&time=epochSeconds]`: EDR and category at a point
- `GET /api/live/aircraft?south=..&west=..&north=..&east=..`: live aircraft with the turbulence each one is in
- `GET /api/flights/lookup?q=UA1517`: route (adsbdb) and live position for a flight number or callsign
- `POST /api/flights/analyze`: turbulence forecast along a flight, gate to gate
- `GET /api/live/flights/{hex}/stream`: server-sent events, one update every 10 s for a followed flight
