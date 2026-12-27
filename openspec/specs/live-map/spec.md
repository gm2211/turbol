# live-map Specification

## Purpose

Live map. The default page is a map of current turbulence and the aircraft flying through it.

## Requirements

### Requirement: Root opens map

Opening the site root shows the live map.

Legacy id: `root-opens-map`

- Implementation: frontend/src/router/index.ts
- Test-source: frontend/src/router/__tests__/root.spec.ts
- Formal: none (redirect is a single static route entry)
- Verify: test live-map/root-opens-map:

### Requirement: Turbulence overlay by level

The map shows a translucent turbulence overlay for a chosen frame and flight level, drawn from tiles
rendered by the backend.

Legacy id: `turbulence-overlay-by-level`

- Implementation: frontend/src/views/LiveMapView.vue
- Implementation: backend/src/main/scala/com/gm2211/turbol/endpoints/TurbulenceEndpoint.scala
- Implementation: backend/src/main/scala/com/gm2211/turbol/turbulence/TileRenderer.scala
- Test-source: frontend/src/views/__tests__/LiveMapView.spec.ts
- Test-source: backend/src/test/scala/com/gm2211/turbol/endpoints/TurbulenceEndpointTest.scala
- Formal: none (layer URL and tile rendering are stateless; layer swapping is modelled under smooth-forecast-scrub)
- Verify: test live-map/turbulence-overlay-by-level:

### Requirement: Fast first paint

The map with its turbulence overlay paints in under a second on a warm server; aircraft are not on
that path and may fill in afterwards.

Source: "too slow - 40s to fully load - should take under 1s - if we want to gradually populate
aircrafts, that's ok"

Legacy id: `fast-first-paint`

- Implementation: frontend/index.html
- Implementation: backend/src/main/scala/com/gm2211/turbol/turbulence/TileRenderer.scala
- Implementation: frontend/src/views/LiveMapView.vue
- Formal: none (a wall-clock first-paint goal in a real browser against a deployed server; not expressible as a model or unit test)

### Requirement: Load time goal

On a cold load the basemap shows at once (about 1 s) and the map area is never blank, even while the
backend is slow or restarting; turbulence tiles start showing within 2 s and every tile of the
visible view at the current level is drawn within 6 s.

Details: Definitions are the coordinator's defaults, not Giulio's words: "immediately" = basemap by
about 1 s; "start" = first turbulence tile; "fully" = all visible-viewport tiles for the selected
level. A restart or deploy counts: the map must not sit without turbulence for minutes while the
server reloads data. The 12:54Z blank map was Leaflet starting before the stylesheet applied (seen
in WebKit on a warm, service-worker-served load): Leaflet pinned the container to position: relative
and it stayed 0 px high. Measured on 2026-10-12 after that fix: the remaining Safari delay was the
server itself. On its tenth of a CPU, rendering a new forecast's tiles in the background held the
page back up to 6 s and the first turbulence tile up to 15 s, and a warm load still waited up to 3 s
for the page before falling back to the copy on the phone. Background rendering now steps aside
while a visitor is being served, and a warm load waits under a second.

Source: "map should always load immediately, turbulence data should start being displayed within
2seconds and fully load within 6 seconds" (Giulio, turbol project chat, 2026-10-12 12:54Z
(screenshot of a blank map at FL350))

Legacy id: `load-time-goal`

- Implementation: frontend/index.html
- Implementation: frontend/src/sw.ts
- Implementation: backend/src/main/scala/com/gm2211/turbol/turbulence/TurbulenceDataUpdater.scala
- Formal: none (wall-clock load-time goals on real hardware and network; not expressible as a model or unit test)

### Requirement: Flights toggle

The map opens with turbulence only, and its Flights selector starts on None on every visit (an
earlier choice is not remembered). Picking an option adds either every airborne aircraft in view or
a random sample of 100.

Details: Changed 2026-10-12: the selector used to remember the last choice per browser; Giulio asked
for it to always start on None ("default selection should be no flights displayed", turbol project
chat, 2026-10-12 05:40Z).

Source: "starting with just the map with turbulence, then having a toggle to show all flights"

Legacy id: `flights-toggle`

- Implementation: frontend/src/views/LiveMapView.vue
- Test-source: frontend/src/views/__tests__/LiveMapView.spec.ts
- Formal: none (a plain component state default; covered by tests)
- Verify: test live-map/flights-toggle:

### Requirement: Flights toggle fits panel

The Flights selector fits inside the map's panel on desktop and phone widths, with every option
fully visible and the chosen one clearly highlighted.

Source: "ui mangled" (Giulio, turbol project chat, 2026-10-12 04:22Z (screenshot of "All" clipped at
the panel edge))

Legacy id: `flights-toggle-fits-panel`

- Implementation: frontend/src/views/LiveMapView.vue
- Formal: none (pure visual layout (CSS); needs a real browser)

### Requirement: Wasd pan

Holding W, A, S or D pans the live map up, left, down or right, smoothly and continuously, in 2D and
3D. The keys are ignored while typing in a text field such as Add flight.

Source: "wasd should pan map" (Giulio, turbol project chat, 2026-10-12 05:42Z)

Legacy id: `wasd-pan`

- Implementation: frontend/src/util/keyPan.ts
- Implementation: frontend/src/views/LiveMapView.vue
- Test-source: frontend/src/util/__tests__/keyPan.spec.ts
- Test-source: frontend/src/views/__tests__/LiveMapView.spec.ts
- Formal: none (a per-frame loop over the held keys; covered by tests with a driven clock)
- Verify: test live-map/wasd-pan:

### Requirement: Qe rotate

Holding Q turns the map counter-clockwise and E clockwise, smoothly and continuously. The 2D map
can't turn, so in 2D the keys open the 3D view, still flat, and turn it there. The keys are ignored
while typing in a text field.

Source: "q,e should rotate map" (Giulio, turbol project chat, 2026-10-12 12:30Z)

Legacy id: `qe-rotate`

- Implementation: frontend/src/util/keyPan.ts
- Implementation: frontend/src/views/LiveMapView.vue
- Test-source: frontend/src/util/__tests__/keyPan.spec.ts
- Test-source: frontend/src/views/__tests__/LiveMapView.spec.ts
- Formal: none (a per-frame loop over the held keys; covered by tests with a driven clock)
- Verify: test live-map/qe-rotate:

### Requirement: Smooth map motion

Panning, rotating and zooming the live map are completely smooth, in 2D and 3D, with every input:
mouse drag, wheel, trackpad scroll and pinch, right-drag or shift+drag, touch, and the W/A/S/D and
Q/E keys. Wheel and pinch zoom glide continuously and stop where the gesture ends, rather than
jumping a whole level.

Details: Assumed target, since none was given: about 60 fps during continuous motion, 95% of frames
under 17 ms and none over 33 ms, on a Mac and an emulated mid-range phone. Only the selected hour's
tile layer is on the 2D map (Leaflet moves every layer on every frame), held keys move the map like
a drag (one moveend when they're let go), the EDR readout stays hidden while the map moves, and zoom
stops at the basemap's last level (12).

Source: "map panning, rotating, zooming in and out must be completely smooth" (Giulio, turbol
project chat, 2026-10-12 12:30Z)

Legacy id: `smooth-map-motion`

- Implementation: frontend/src/util/smoothWheelZoom.ts
- Implementation: frontend/src/util/keyPan.ts
- Implementation: frontend/src/views/LiveMapView.vue
- Formal: none (a frame-time (fps) goal on real devices; not expressible as a model or unit test)

### Requirement: Random flights sample

"100 random" shows a random sample of 100 airborne flights from the searched area and draws a fresh
sample every 30 seconds. After the map moves, a "Search this area" button samples the new view
instead of reloading on every pan.

Source: "I should be able to "show 100 random flights" (and rotate them, or something like the
"search in this area" that google maps does)"

Legacy id: `random-flights-sample`

- Implementation: frontend/src/views/LiveMapView.vue
- Test-source: frontend/src/views/__tests__/LiveMapView.spec.ts
- Formal: none (random sampling on a timer; covered by tests with fake time)
- Verify: test live-map/random-flights-sample:

### Requirement: Flights stream in

Showing all flights adds planes a few at a time (a few milliseconds of work per frame, nearest the
centre first) and moves existing ones in place, so the page never freezes, in 2D and 3D.

Source: "selecting load all flights should load them a few at a time, smoothly and without freezing
the page"

Legacy id: `flights-stream-in`

- Implementation: frontend/src/views/LiveMapView.vue
- Implementation: frontend/src/components/turbulence/planeIcon.ts
- Test-source: frontend/src/views/__tests__/LiveMapView.spec.ts
- Formal: quint formal/models/flightsStream.qnt finishedShowsLatest main=flightsStream
- Formal: quint formal/models/flightsStream.qnt finishedShowsLatest main=flightsStreamNoCancel expect=fails
- Verify: test live-map/flights-stream-in:

### Requirement: Add flight by number

A field on the map adds a specific flight by flight number or callsign: it is drawn highlighted and
labelled, kept up to date, removable, and kept in the page URL. Flights that are not airborne get a
message instead.

Source: "the ability to add a specific flight number right here"

Legacy id: `add-flight-by-number`

- Implementation: frontend/src/views/LiveMapView.vue
- Test-source: frontend/src/views/__tests__/LiveMapView.spec.ts
- Formal: none (request and response handling with no concurrency rules in the requirement; covered by tests)
- Verify: test live-map/add-flight-by-number:

### Requirement: Add flight by route

The same field also takes a route ("JFK LAX", "JFK-LAX", ICAO codes too) and a day, today by
default. For today it lists the flights in the air now on that route; picking one adds it to the map
and follows it. Another day links to Analyze's forecast for the route on that day.

Details: Only live positions are available (no keyless schedule source), so "in the air now" is the
only list; the other-day link is the assumed default for days with no live flights. Candidates are
aircraft near the great circle and heading for the destination, kept when the adsb.im routeset
(adsbdb as fallback) lists origin then destination as consecutive stops.

Source: "I should be able to search aircraft by route and day, not just number straight from map"
(Giulio, turbol project thread, 2026-10-12 05:41Z)

Legacy id: `add-flight-by-route`

- Implementation: frontend/src/views/LiveMapView.vue
- Implementation: frontend/src/api/flights.ts
- Implementation: backend/src/main/scala/com/gm2211/turbol/endpoints/FlightsEndpoint.scala
- Test-source: frontend/src/views/__tests__/LiveMapView.spec.ts
- Test-source: frontend/src/api/__tests__/liveTraffic.spec.ts
- Test-source: backend/src/test/scala/com/gm2211/turbol/live/LiveTrafficTest.scala
- Formal: none (parsing and filtering of live results; covered by tests)
- Verify: test live-map/add-flight-by-route:

### Requirement: Smooth forecast scrub

Moving the forecast time slider swaps between hours without the map flashing empty, and a play
button steps through the hours. Until the slider is first touched or Play pressed, the map loads
only the tiles of the hour in view, however it is panned or zoomed. After that, the other hours'
tiles for the area in view are fetched into the browser cache while the map is still, nearest hours
first, and an hour is swapped in only once its tiles are drawn. That preloading runs only on a good
connection (no Data Saver, 4G-class, about 2 Mbps or more where the browser reports it); cached
hours drop out as they pass or a newer nowcast or forecast cycle replaces them. Only the hour in
view is a layer on the map, and in 3D the 2D map carries no tile layers at all.

Details: Changed 2026-10-13, user decision "ship the core bandwidth fixes" (project chat,
2026-10-13): the other hours used to be preloaded after every pan, which with an open tab cost most
of the app's egress. Preloading now waits for the first sign the user wants to scrub.

Source: "sliding through future times should be smoother / maybe we could async preload and cache
future data (with invalidation as time moves on and we need to update from GTG to GTGN to what's
current) and maybe we only do this when we detect a good and fast internet connection"

Legacy id: `smooth-forecast-scrub`

- Implementation: frontend/src/views/LiveMapView.vue
- Implementation: frontend/src/util/network.ts
- Test-source: frontend/src/views/__tests__/LiveMapView.spec.ts
- Formal: quint formal/models/tileSwap.qnt neverFlashesEmpty main=tileSwap
- Formal: quint formal/models/tileSwap.qnt neverFlashesEmpty main=tileSwapNoWait expect=fails
- Formal: quint formal/models/tileSwap.qnt pickedHourShownOrComing main=tileSwap
- Formal: quint formal/models/tileSwap.qnt pickedHourShownOrComing main=tileSwapLateLoadWins expect=fails
- Verify: test live-map/smooth-forecast-scrub:

### Requirement: Live aircraft with turbulence

Airborne aircraft in view are shown with the turbulence category they are flying through right now,
from the nowcast at their position and altitude. Aircraft on the ground are hidden.

Legacy id: `live-aircraft-with-turbulence`

- Implementation: backend/src/main/scala/com/gm2211/turbol/endpoints/LiveEndpoint.scala
- Test-source: backend/src/test/scala/com/gm2211/turbol/endpoints/LiveEndpointTest.scala
- Formal: none (a pure per-aircraft lookup; covered by unit tests)
- Verify: test live-map/live-aircraft-with-turbulence:

### Requirement: Neutral planes with turbulence ring

Planes are drawn in one neutral colour. Turbulence at a plane's own altitude shows as a ring in the
category colour, only for Light or worse, and the legend explains the ring. Popups keep the full
detail.

Source: "green vs yellow vs red aircrafts are confusing"

Legacy id: `neutral-planes-with-turbulence-ring`

- Implementation: frontend/src/components/turbulence/planeIcon.ts
- Implementation: frontend/src/components/turbulence/TurbulenceLegend.vue
- Test-source: frontend/src/components/turbulence/__tests__/planeIcon.spec.ts
- Test-source: frontend/src/views/__tests__/templates.spec.ts
- Formal: none (pure drawing from a category; covered by tests)
- Verify: test live-map/neutral-planes-with-turbulence-ring:

### Requirement: Wide views fill in

Panning or zooming out fills in traffic for the new area without waiting for every region to
refresh: the map polls until the view is complete, no faster than every 10 s, then every 30 s, and
for no more than a minute (after that, or once complete, every 15 s). A pan is fetched a second
after the map stops. The server sends only the aircraft inside the view, each once, with positions
rounded to 4 decimals and EDR to 2. Aircraft from older data are dead-reckoned so they line up with
fresher ones. A view too wide to fetch whole keeps the regions around its centre.

Details: Changed 2026-10-13, user decision "ship the core bandwidth fixes" (project chat,
2026-10-13): polling every 3 s with overlapping, duplicated cells was the largest single source of
egress.

Legacy id: `wide-views-fill-in`

- Implementation: frontend/src/util/trafficPoll.ts
- Implementation: backend/src/main/scala/com/gm2211/turbol/endpoints/LiveEndpoint.scala
- Implementation: backend/src/main/scala/com/gm2211/turbol/live/LiveTrafficService.scala
- Test-source: frontend/src/util/__tests__/trafficPoll.spec.ts
- Test-source: frontend/src/views/__tests__/LiveMapView.spec.ts
- Test-source: frontend/src/api/__tests__/liveTraffic.spec.ts
- Test-source: backend/src/test/scala/com/gm2211/turbol/endpoints/LiveEndpointTest.scala
- Test-source: backend/src/test/scala/com/gm2211/turbol/live/LiveTrafficTest.scala
- Formal: none (timing arithmetic and pure cropping; covered by unit tests)
- Verify: test live-map/wide-views-fill-in:

### Requirement: Pause when hidden or idle

While the tab is hidden, or has had no pointer, key, touch or wheel input for about 10 minutes, the
live map stops polling traffic, tracked flights and turbulence status, stops Play, and closes any
followed-flight stream. When the page is visible and used again, everything resumes and refreshes at
once.

Source: "ship the core bandwidth fixes" (user decision, turbol project chat, 2026-10-13 (Render
egress of ~6 GB in 2.5 days))

Legacy id: `pause-when-hidden-or-idle`

- Implementation: frontend/src/util/usePageActive.ts
- Implementation: frontend/src/views/LiveMapView.vue
- Implementation: frontend/src/components/turbulence/FollowStrip.vue
- Test-source: frontend/src/util/__tests__/usePageActive.spec.ts
- Test-source: frontend/src/views/__tests__/LiveMapView.spec.ts
- Test-source: frontend/src/views/__tests__/FollowStrip.spec.ts
- Formal: quint formal/models/livePolling.qnt noPollWhileInactive main=livePolling
- Formal: quint formal/models/livePolling.qnt noPollWhileInactive main=livePollingUnguarded expect=fails
- Formal: quint formal/models/livePolling.qnt chainsAliveWhileActive main=livePolling
- Formal: quint formal/models/livePolling.qnt chainsAliveWhileActive main=livePollingNoResume expect=fails
- Verify: test live-map/pause-when-hidden-or-idle:

### Requirement: Coarse layer visible

The map draws GTG's edge as a dashed line. The legend explains it (US: GTG 3 km, outside: WAFS/GFS
about 28 km), the panel names the global layer's source, resolution and GFS cycle, the hover readout
adds "WAFS/GFS ~28 km" outside GTG, and the attribution credits all sources. The coarse layer is
drawn in its native blocks rather than smoothed.

Source: "can we add at least transatlantic coverage?" (Giulio, turbol project chat, 2026-10-12
00:18Z (Transatlantic turbulence coverage))

Legacy id: `coarse-layer-visible`

- Implementation: frontend/src/views/LiveMapView.vue
- Implementation: frontend/src/components/turbulence/TurbulenceLegend.vue
- Implementation: backend/src/main/scala/com/gm2211/turbol/turbulence/TileRenderer.scala
- Test-source: frontend/src/views/__tests__/LiveMapView.spec.ts
- Test-source: frontend/src/views/__tests__/templates.spec.ts
- Test-source: frontend/src/views/__tests__/EdrHover.spec.ts
- Test-source: backend/src/test/scala/com/gm2211/turbol/turbulence/TileRendererTest.scala
- Formal: none (static presentation and nearest-neighbour drawing; covered by tests)
- Verify: test live-map/coarse-layer-visible:

### Requirement: Edr on hover

Hovering the map (or tapping it on touch devices) shows the EDR value, turbulence category and
selected flight level for the grid cell under the pointer, for the selected frame. While a cell's
value is loading it shows "EDR … · … · <level>", never a reading from another cell.

Legacy id: `edr-on-hover`

- Implementation: frontend/src/components/turbulence/EdrHover.vue
- Implementation: backend/src/main/scala/com/gm2211/turbol/endpoints/TurbulenceEndpoint.scala
- Test-source: frontend/src/views/__tests__/EdrHover.spec.ts
- Test-source: backend/src/test/scala/com/gm2211/turbol/endpoints/TurbulenceEndpointTest.scala
- Formal: quint formal/models/edrHover.qnt neverShowsOtherCell main=edrHover
- Formal: quint formal/models/edrHover.qnt neverShowsOtherCell main=edrHoverLateReplyWins expect=fails
- Verify: test live-map/edr-on-hover:

### Requirement: Inspect cursor

Over the map the pointer is a thin precision crosshair (not a gun-sight), including over turbulence
patches; it becomes a grabbing hand while dragging and a pointer only over aircraft and controls, in
2D and 3D.

Legacy id: `inspect-cursor`

- Implementation: frontend/src/components/turbulence/mapCursor.ts
- Implementation: frontend/src/views/LiveMapView.vue
- Test-source: frontend/src/components/turbulence/__tests__/mapCursor.spec.ts
- Formal: none (a static cursor choice; covered by tests)
- Verify: test live-map/inspect-cursor:

### Requirement: Shift drag into 3d

Shift+dragging the live map tilts and rotates it into 3D, where aircraft sit at their altitude and
the turbulence volume shows around the selected flight level. Clicking an aircraft in 3D returns to
2D with its popup open.

Legacy id: `shift-drag-into-3d`

- Implementation: frontend/src/views/LiveMapView.vue
- Implementation: frontend/src/components/turbulence/Map3D.vue
- Test-source: frontend/src/views/__tests__/LiveMapView.spec.ts
- Formal: none (a single pointer gesture; covered by tests)
- Verify: test live-map/shift-drag-into-3d:

### Requirement: Toggle 2d 3d

A 2D/3D toggle on the live map flattens back to the 2D map, or tilts up into 3D. The 3D library
loads only the first time 3D is opened, so the 2D map stays light.

Legacy id: `toggle-2d-3d`

- Implementation: frontend/src/views/LiveMapView.vue
- Test-source: frontend/src/views/__tests__/LiveMapView.spec.ts
- Formal: none (a two-state mode switch; covered by page tests, and the separate 3D chunk by view-3d/loads-on-demand)
- Verify: test live-map/toggle-2d-3d:

### Requirement: Altitude rail

A vertical flight-level rail on the map picks the level of the turbulence overlay in 2D, and the
band of levels shown in 3D.

Legacy id: `altitude-rail`

- Implementation: frontend/src/components/turbulence/AltitudeRail.vue
- Implementation: frontend/src/views/LiveMapView.vue
- Test-source: frontend/src/views/__tests__/templates.spec.ts
- Test-source: frontend/src/views/__tests__/LiveMapView.spec.ts
- Formal: none (two plain bound values; covered by tests)
- Verify: test live-map/altitude-rail:
