# follow-flight Specification

## Purpose

Follow a flight. Follow one aircraft in flight and see what is coming up for it, in passenger terms.
Following happens on the live map; there is no separate Follow page.

## Requirements

### Requirement: Follow on live map

Adding a flight on the live map, tapping its chip, or choosing Follow in an aircraft's popup follows
that flight on the live map. The followed flight is kept in the page URL, and old /follow/<aircraft>
links open the live map with that flight followed. The nav has no Follow tab.

Details: Giulio picked "Merge into map" on the decision card "Fold 'Follow a flight' into the live
map?" (project chat, 2026-10-12).

Source: "give me a few more designs for this page - it does not look professional / what's the
difference? Also if I just wanna follow on the map, should I not just use the map"

Legacy id: `follow-on-live-map`

- Implementation: frontend/src/views/LiveMapView.vue
- Implementation: frontend/src/router/index.ts
- Implementation: frontend/src/components/layout/navRoutes.ts
- Test-source: frontend/src/views/__tests__/followMap.spec.ts
- Test-source: frontend/src/router/__tests__/followLinks.spec.ts
- Formal: none (UI wiring between controls and the URL; covered by page and router tests)
- Verify: test follow-flight/follow-on-live-map:

### Requirement: Follow strip

A followed flight gets a strip along the bottom of the map (a bottom sheet on phones) with how fresh
the data is, origin-to-destination progress, turbulence right now with EDR, altitude and speed, the
next-hour headline, a bar of the next 90 minutes (or the rest of the route), and the worst category
in the next hour. Closing it stops following. The legend, and on phones the 2D/3D toggle, are hidden
while it is open.

Details: Chosen from three panel designs (flight strip, side card, flight sheet) published as the
"Follow panel options" artifact.

Legacy id: `follow-strip`

- Implementation: frontend/src/components/turbulence/FollowStrip.vue
- Implementation: frontend/src/views/LiveMapView.vue
- Test-source: frontend/src/components/turbulence/__tests__/followStrip.spec.ts
- Test-source: frontend/src/views/__tests__/followMap.spec.ts
- Formal: none (the strip displays one update; covered by component tests)
- Verify: test follow-flight/follow-strip:

### Requirement: Follow map ribbon

While following, the map shows the aircraft labelled, its trail so far, and the path ahead as a
ribbon coloured by turbulence category. It centres on the aircraft, then only pans when the aircraft
nears the edge, and switches the map altitude once to the level nearest the aircraft.

Legacy id: `follow-map-ribbon`

- Implementation: frontend/src/views/LiveMapView.vue
- Test-source: frontend/src/views/__tests__/followMap.spec.ts
- Formal: none (drawing one update on the map; covered by page tests)
- Verify: test follow-flight/follow-map-ribbon:

### Requirement: Follow updates every ten seconds

Following an aircraft streams an update about it every 10 seconds until following stops. The stream
is closed while the tab is hidden or idle (no input for about 10 minutes) and reopened when the page
is used again, its first update coming at once. The path ahead is sent with the first update and
again only when the analysis changes (and every couple of minutes regardless); the other updates
carry the aircraft and summary, and the map keeps the last path. Numbers on the path are rounded to
what the map can show.

Details: Changed 2026-10-13, user decision "ship the core bandwidth fixes" (project chat,
2026-10-13).

Legacy id: `follow-updates-every-ten-seconds`

- Implementation: backend/src/main/scala/com/gm2211/turbol/endpoints/LiveEndpoint.scala
- Implementation: frontend/src/api/follow.ts
- Implementation: frontend/src/components/turbulence/FollowStrip.vue
- Test-source: backend/src/test/scala/com/gm2211/turbol/endpoints/LiveStreamTest.scala
- Test-source: backend/src/test/scala/com/gm2211/turbol/endpoints/LiveEndpointTest.scala
- Test-source: frontend/src/api/__tests__/follow.spec.ts
- Test-source: frontend/src/components/turbulence/__tests__/followStrip.spec.ts
- Formal: quint formal/models/followStream.qnt pathMatchesAnalysis main=followStream
- Formal: quint formal/models/followStream.qnt pathMatchesAnalysis main=followStreamBroken expect=fails
- Formal: quint formal/models/followStream.qnt resentRegularly main=followStream
- Formal: quint formal/models/followStream.qnt resentRegularly main=followStreamNoRefresh expect=fails
- Verify: test follow-flight/follow-updates-every-ten-seconds:

### Requirement: Next hour headline

Each update leads with a headline about the next hour, such as "Smooth now. Light bumps expected in
about 12 min for about 5 min." or "Moderate turbulence right now."

Legacy id: `next-hour-headline`

- Implementation: backend/src/main/scala/com/gm2211/turbol/live/LiveFlightTracker.scala
- Test-source: backend/src/test/scala/com/gm2211/turbol/live/LiveFlightTrackerTest.scala
- Formal: none (a case analysis over the next hour of points; covered by unit tests)
- Verify: test follow-flight/next-hour-headline:

### Requirement: Route only if heading there

The scheduled route is used for the rest of the flight only when the aircraft is actually heading
for that destination.

Legacy id: `route-only-if-heading-there`

- Implementation: backend/src/main/scala/com/gm2211/turbol/live/LiveFlightTracker.scala
- Implementation: backend/src/main/scala/com/gm2211/turbol/live/LiveTrafficClient.scala
- Test-source: backend/src/test/scala/com/gm2211/turbol/live/LiveFlightTrackerTest.scala
- Test-source: backend/src/test/scala/com/gm2211/turbol/live/LiveTrafficTest.scala
- Formal: none (a geometric predicate; covered by unit tests)
- Verify: test follow-flight/route-only-if-heading-there:

### Requirement: No data outside coverage

Where neither GTG nor the global layer has data, the headline says there is no turbulence data here
rather than calling the flight smooth.

Legacy id: `no-data-outside-coverage`

- Implementation: backend/src/main/scala/com/gm2211/turbol/live/LiveFlightTracker.scala
- Implementation: backend/src/main/scala/com/gm2211/turbol/turbulence/TurbulenceStore.scala
- Test-source: backend/src/test/scala/com/gm2211/turbol/live/LiveFlightTrackerTest.scala
- Formal: none (a case analysis on missing data; covered by unit tests)
- Verify: test follow-flight/no-data-outside-coverage:

### Requirement: Follow first update from cache

The first update for a followed flight starts from the live map's cached traffic when it saw the
aircraft in the last 5 minutes (dead-reckoned to now), so it does not wait on adsb.lol; later
updates ask adsb.lol and fall back to the cache when it fails. When the map has no recent sighting,
the first update waits at most 3 s for adsb.lol, then starts from a sighting up to 15 minutes old,
shown with its age, rather than wait out adsb.lol's rate limit.

Legacy id: `follow-first-update-from-cache`

- Implementation: backend/src/main/scala/com/gm2211/turbol/live/LiveFlightTracker.scala
- Implementation: backend/src/main/scala/com/gm2211/turbol/live/LiveTrafficService.scala
- Test-source: backend/src/test/scala/com/gm2211/turbol/live/LiveFlightTrackerTest.scala
- Formal: quint formal/models/sharedFetch.qnt laterUpdatesAskAgain main=sharedFetch
- Formal: quint formal/models/sharedFetch.qnt laterUpdatesAskAgain main=sharedFetchBroken expect=fails
- Verify: test follow-flight/follow-first-update-from-cache:

### Requirement: Follow updates delivered promptly

Each update on the followed flight's stream reaches the browser when it is sent, not held by a proxy
until the next one: the stream is marked no-transform and each event is followed by a short comment
that flushes it. Each update waits at most 2 s for adsb.lol (0.3 s when it has a report from the
last 25 s), else goes on from the latest report it has (adsb.lol's last, or the map's traffic,
dead-reckoned to now). While adsb.lol has no request to spare (its rate limit), the airframe is
asked of adsb.fi's open data API instead (same format, at most one request a second), so updates
don't queue behind the limit.

Legacy id: `follow-updates-delivered-promptly`

- Implementation: backend/src/main/scala/com/gm2211/turbol/live/LiveFlightTracker.scala
- Implementation: backend/src/main/scala/com/gm2211/turbol/endpoints/LiveEndpoint.scala
- Implementation: backend/src/main/scala/com/gm2211/turbol/live/LiveTrafficClient.scala
- Test-source: backend/src/test/scala/com/gm2211/turbol/live/LiveFlightTrackerTest.scala
- Test-source: backend/src/test/scala/com/gm2211/turbol/endpoints/LiveStreamTest.scala
- Test-source: backend/src/test/scala/com/gm2211/turbol/live/LiveTrafficFallbackTest.scala
- Formal: none (wall-clock waits, HTTP headers and a rate limit; covered by timed tests)
- Verify: test follow-flight/follow-updates-delivered-promptly:
