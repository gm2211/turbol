# view-3d Specification

## Purpose

3D view. The turbulence volume in 3D, with aircraft at their altitude. It lives in the live map's 3D
mode; there is no separate 3D page.

## Requirements

### Requirement: Volume voxels

3D draws a loaded frame's turbulence by category, stacking vertically adjacent cells of the same
category at a grid point into one column whose tooltip gives its level range and worst EDR. Outside
GTG the global layer is drawn in visibly larger 1.5 degree blocks.

Legacy id: `volume-voxels`

- Implementation: frontend/src/components/turbulence/volumeBuild.ts
- Implementation: backend/src/main/scala/com/gm2211/turbol/turbulence/VolumeSampler.scala
- Implementation: frontend/src/components/turbulence/columns.ts
- Test-source: frontend/src/components/turbulence/__tests__/volumeBuild.spec.ts
- Test-source: backend/src/test/scala/com/gm2211/turbol/turbulence/GlobalLayerTest.scala
- Test-source: frontend/src/components/turbulence/__tests__/view3d.spec.ts
- Formal: none (pure data transformation)
- Verify: test view-3d/volume-voxels:

### Requirement: True heights

A given altitude is drawn at the same height at every latitude, so coarse blocks far north never
look taller than higher fine ones. Web Mercator draws heights 1/cos(latitude) taller, as it does
widths, so 3D undoes that factor for every height (blocks, planes, the level outline); widths keep
the map's stretch.

Source: "fl370 on lower resolution looks taller than fl450 on higher resolution - I understand it's
because of size of block to indicate lower resolution but feels weird"

Legacy id: `true-heights`

- Implementation: frontend/src/components/turbulence/scene3d.ts
- Test-source: frontend/src/components/turbulence/__tests__/view3d.spec.ts
- Formal: none (arithmetic on one projection factor)
- Verify: test view-3d/true-heights:

### Requirement: Level under pointer

Hovering a stacked column names the single level under the pointer and that level's own EDR, above
the column's range and worst EDR, so the data's native 1,000 ft levels stay readable without drawing
a block per level.

Source: "can we get more granualr with flight levels with GTG and GTGN?"

Legacy id: `level-under-pointer`

- Implementation: frontend/src/components/turbulence/volumeProfile.ts
- Implementation: frontend/src/components/turbulence/columns.ts
- Test-source: frontend/src/components/turbulence/__tests__/volumeProfile.spec.ts
- Test-source: frontend/src/components/turbulence/__tests__/view3d.spec.ts
- Formal: none (pure lookup and formatting)
- Verify: test view-3d/level-under-pointer:

### Requirement: All levels

Every flight level can be shown at once: the flight-level rail's full range is "All levels", and
light turbulence can be hidden.

Source: "I should be able to see all flight levels"

Legacy id: `all-levels`

- Implementation: frontend/src/components/turbulence/columns.ts
- Implementation: frontend/src/components/turbulence/AltitudeRail.vue
- Test-source: frontend/src/components/turbulence/__tests__/view3d.spec.ts
- Formal: none (pure filter over levels)
- Verify: test view-3d/all-levels:

### Requirement: Loads on demand

The 3D library loads only when 3D is first opened, or ahead of time while the live map is idle on a
good connection, keeping other pages light.

Legacy id: `loads-on-demand`

- Implementation: frontend/src/views/LiveMapView.vue
- Implementation: frontend/src/util/network.ts
- Test-source: frontend/src/components/turbulence/__tests__/view3d.spec.ts
- Formal: none (property of the static import graph)
- Verify: test view-3d/loads-on-demand:

### Requirement: Loads without freezing

Opening 3D never freezes the page: the volume downloads and is prepared off the main thread,
progress is shown, and columns nearest the camera appear first.

Source: "also first load takes forever (it's good we're caching and it's amazingly fast afterwards,
but incremental and smooth loading would be great instead of freezing the page)"

Legacy id: `loads-without-freezing`

- Implementation: frontend/src/components/turbulence/volumeWorker.ts
- Implementation: frontend/src/components/turbulence/Map3D.vue
- Test-source: frontend/src/components/turbulence/__tests__/view3d.spec.ts
- Formal: none (one worker posting an ordered stream to one reader, no interleaving to explore)
- Verify: test view-3d/loads-without-freezing:

### Requirement: No separate page

There is no 3D tab. Old /3d links, and the 3D buttons in aircraft popups and Analyze, open the live
map in 3D with that flight added.

Source: "since we have 3d view in live map, no need for dedicated tab (but we should borrow the
"vertical" FL control)"

Legacy id: `no-separate-page`

- Implementation: frontend/src/router/index.ts
- Test-source: frontend/src/__tests__/opensOffline.spec.ts
- Formal: none (static route table)
- Verify: test view-3d/no-separate-page:

### Requirement: Operable in 3s

3D loads and is operable within 3 seconds: the map, the turbulence columns for the shown levels, and
pan, tilt and rotate. The volume comes as compact binary, compressed once when a frame is built (the
opening frame ahead of time), and the live map fetches it while 2D is up. To keep it small, 3D EDR
values are rounded down to 0.01 (implementation choice, not a user decision); the Medium thresholds
are whole hundredths, so no column changes category. This holds on a first visit too: the 3D
renderer starts without waiting for the page's load event, which the map's tiles can hold back for
over a minute.

Source: "3d view loads and is operable within 3 seconds"

Legacy id: `operable-in-3s`

- Implementation: frontend/src/components/turbulence/volumeCodec.ts
- Implementation: backend/src/main/scala/com/gm2211/turbol/turbulence/VolumeSampler.scala
- Implementation: frontend/src/components/turbulence/Map3D.vue
- Formal: none (a wall-clock performance goal)

### Requirement: Flight corridor

With an analyzed route on, 3D shows only the air around the flight instead of the frame's blocks:
6,000 ft above and below its altitude in 1,000 ft levels and 60 km either side of its track in 15 km
steps, sampled when the flight passes each point and classified for its aircraft, the same way as
the route. A switch in the 3D panel goes back to the whole layer.

Details: Light-or-worse cells are drawn as boxes turned to the track; the cells the flight flies
through are bright and the rest faint, and the line is colored by the cell it is in, so it always
matches the boxes around it. Hovering a cell names its level, time, distance from the plan and
category. The 6,000 ft and 60 km extents and 15 km steps are defaults chosen by Claude (one GTG
level and about one GTG block per step), not user decisions.

Source: "when focusing on a single flight we should have a view of turbulence focused on turbulence
above and below and around the flight path" (Giulio, turbol project thread, 2026-10-13)

Legacy id: `flight-corridor`

- Implementation: backend/src/main/scala/com/gm2211/turbol/turbulence/RouteCorridor.scala
- Implementation: frontend/src/components/turbulence/corridor.ts
- Test-source: backend/src/test/scala/com/gm2211/turbol/turbulence/RouteCorridorTest.scala
- Test-source: frontend/src/components/turbulence/__tests__/corridor.spec.ts
- Test-source: frontend/src/components/turbulence/__tests__/view3d.spec.ts
- Formal: none (pure sampling and classification)
- Verify: test view-3d/flight-corridor:

### Requirement: Flight what if

Sliders try the flight up to 6,000 ft higher or lower and up to 60 km left or right of its track;
the line moves and recolors through the corridor, the planned path stays faintly visible, and the
minutes at Moderate or worse are compared with the plan. A button applies the smoothest nearby
option (fewest minutes at Moderate or worse, then at Light, then the smallest change).

Details: A change eases in over the first 300 km after takeoff and out over the last 300 km before
landing (Claude's default), so the flight still leaves and reaches its airports and a detour bends
away and back. The same sliders are on Analyze, and "Explore in 3D" carries the tried flight over.

Source: "it would be good to have some ux to make it easier to see intersections as well as
experiment with what the turbulence would look like if flight were to go higher or lower or take
slight detour." (Giulio, turbol project thread, 2026-10-13)

Legacy id: `flight-what-if`

- Implementation: frontend/src/components/turbulence/corridor.ts
- Implementation: frontend/src/api/flights.ts
- Test-source: frontend/src/components/turbulence/__tests__/corridor.spec.ts
- Test-source: frontend/src/components/turbulence/__tests__/view3d.spec.ts
- Formal: none (pure path and minute calculations)
- Verify: test view-3d/flight-what-if:

### Requirement: Flight projections

Next to the flight in 3D and on the Analyze page, two flat views of the corridor share the
timeline's cursor: a side view (time along the route against altitude, with the levels above and
below) and a top view (time against distance either side of the track, at the flight's level), with
the planned and tried flight drawn through them.

Details: Hovering the route in 3D, the timeline or either view moves the same cursor; in 3D a marker
shows where the flight is at that minute. On phones the views sit in the 3D settings sheet.

Source: "tangentially, in the analysis view it would be good to pair 3d views to 2s projections of
3d position of plane wrt to turbulence" (Giulio, turbol project thread, 2026-10-13)

Legacy id: `flight-projections`

- Implementation: frontend/src/components/turbulence/CorridorProjections.vue
- Formal: none (canvas drawing and pointer layout)
