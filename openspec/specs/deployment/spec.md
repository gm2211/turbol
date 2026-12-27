# deployment Specification

## Purpose

Run and deploy. One Docker service plus Postgres. In the container nginx serves the built frontend
and passes /api to the backend, so the app's files never wait on the JVM.

## Requirements

### Requirement: Egress budget

Browsers fetch each map tile and 3D volume once: tiles and volumes named by a frame id are served
with a one-year immutable cache header (tiles also with an ETag, answered 304 when it matches),
while "latest" and "opening" stay cached for a minute. robots.txt keeps crawlers off /api. A
forgotten tab costs the server nothing (pause-when-hidden-or-idle), and an open one on the live map
should stay far under the free plan's egress, of which 6 GB went in 2.5 days before this.

Source: "ship the core bandwidth fixes" (user decision, turbol project chat, 2026-10-13 (Render
egress of ~6 GB in 2.5 days))

Legacy id: `egress-budget`

- Implementation: backend/src/main/scala/com/gm2211/turbol/endpoints/TurbulenceEndpoint.scala
- Implementation: deployment/render/nginx.conf
- Implementation: frontend/public/robots.txt
- Test-source: backend/src/test/scala/com/gm2211/turbol/endpoints/TurbulenceEndpointTest.scala
- Test-source: backend/src/test/scala/com/gm2211/turbol/endpoints/PackEndpointTest.scala
- Test-source: frontend/src/__tests__/deployment.spec.ts
- Formal: none (static response headers per URL)
- Verify: test deployment/egress-budget:

### Requirement: Run locally

`./run.sh` starts Postgres, the backend and the frontend for local use.

Legacy id: `run-locally`

- Implementation: run.sh
- Implementation: dev/run-backend.sh
- Test-source: frontend/src/__tests__/deployment.spec.ts
- Formal: none (a linear start script)
- Verify: test deployment/run-locally:

### Requirement: Render free plan

The app deploys to Render's free plan from render.yaml and fits in 512 MB with every 3D frame
loaded. Pushes to develop redeploy.

Legacy id: `render-free-plan`

- Implementation: render.yaml
- Implementation: Dockerfile
- Test-source: backend/src/test/scala/com/gm2211/turbol/DeploymentTest.scala
- Formal: none (deployment configuration and a memory limit)
- Verify: test deployment/render-free-plan:

### Requirement: Keep awake on render

On Render the backend pings its own public URL so the free instance does not sleep between nowcasts.

Legacy id: `keep-awake-on-render`

- Implementation: backend/src/main/scala/com/gm2211/turbol/background/KeepAwake.scala
- Test-source: backend/src/test/scala/com/gm2211/turbol/background/KeepAwakeTest.scala
- Formal: none (a single timer loop)
- Verify: test deployment/keep-awake-on-render:

### Requirement: Ci disabled

GitHub Actions workflows run only on manual dispatch; no push or PR triggers CI, and merges never
wait on CI.

Source: "never wait on ci - in fact, disable ci"

Legacy id: `ci-disabled`

- Implementation: .github/workflows/scala.yml
- Implementation: .github/workflows/specify.yml
- Test-source: backend/src/test/scala/com/gm2211/turbol/DeploymentTest.scala
- Formal: none (static workflow configuration)
- Verify: test deployment/ci-disabled:

### Requirement: Every view load time

Every view (live map in 2D and 3D, a followed flight, Analyze's start page, a flight and a route)
shows useful, interactive UI within 1 s and all of its data within 6 s, on cold and warm loads.

Details: Cold-load measures: nginx serves the app's files (static-files-off-jvm); index.html starts
fetching a lazily loaded page's code (Analyze, 3D) with the app's own; the build keeps only the
icons the app uses and inlines their font (the full set was 418 KB of CSS and a 403 KB font).

Source: "every view's initial load is < 1second, full load < 6 seconds"

Legacy id: `every-view-load-time`

- Implementation: deployment/render/nginx.conf
- Implementation: frontend/src/main.ts
- Formal: none (a wall-clock performance goal)

### Requirement: Static files off jvm

nginx in the container serves the frontend's files (precompressed) and proxies /api to the backend,
unbuffered so server-sent events and streamed bodies pass straight through.

Legacy id: `static-files-off-jvm`

- Implementation: deployment/render/nginx.conf
- Implementation: deployment/render/entrypoint.sh
- Implementation: Dockerfile
- Test-source: frontend/src/__tests__/deployment.spec.ts
- Formal: none (static proxy configuration)
- Verify: test deployment/static-files-off-jvm:

### Requirement: Map tiles off jvm

The backend saves each map tile it serves or prewarms to disk by frame id, with "latest" linking to
the current nowcast's frame, and nginx serves saved tiles without the JVM; tiles not saved yet go to
the backend.

Legacy id: `map-tiles-off-jvm`

- Implementation: backend/src/main/scala/com/gm2211/turbol/turbulence/TileFiles.scala
- Implementation: backend/src/main/scala/com/gm2211/turbol/endpoints/TurbulenceEndpoint.scala
- Implementation: backend/src/main/scala/com/gm2211/turbol/modules/BackgroundJobsModule.scala
- Implementation: deployment/render/nginx.conf
- Test-source: backend/src/test/scala/com/gm2211/turbol/turbulence/TileFilesTest.scala
- Test-source: frontend/src/__tests__/deployment.spec.ts
- Formal: quint formal/models/latestTiles.qnt latestNeverMovesBack main=latestTiles
- Formal: quint formal/models/latestTiles.qnt latestNeverMovesBack main=latestTilesUnchecked expect=fails
- Verify: test deployment/map-tiles-off-jvm:
