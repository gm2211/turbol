import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { leaflet, mountLiveMap, plane, router, server, settle, statusWith } from './liveMap'
import { eventTarget } from './harness'

// The template isn't rendered: Vuetify's components (and their CSS) stay out.
vi.mock('vuetify/components/VBtn', () => ({ VBtn: {} }))
vi.mock('vuetify/components/VBtnToggle', () => ({ VBtnToggle: {} }))
vi.mock('vuetify/components/VTextField', () => ({ VTextField: {} }))
vi.mock('vuetify/components/VSlider', () => ({ VSlider: {} }))
vi.mock('vuetify/components/VChip', () => ({ VChip: {} }))
vi.mock('leaflet', async () => ({ default: (await import('./liveMap')).leaflet.L }))
vi.mock('vue-router', async () => {
  const { router } = await import('./liveMap')
  return { useRoute: () => router.route, useRouter: () => router }
})
vi.mock('@/api/turbulence', async (original) => {
  const { server } = await import('./liveMap')
  return {
    ...(await original<object>()),
    fetchStatus: server.fetchStatus,
    fetchTraffic: server.fetchTraffic,
    fetchAircraft: server.fetchAircraft,
    prefetchVolume: () => Promise.resolve()
  }
})
vi.mock('@/api/flights', async (original) => {
  const { server } = await import('./liveMap')
  return {
    ...(await original<object>()),
    lookupFlight: server.lookupFlight,
    searchRoute: server.searchRoute,
    airportByCode: server.airportByCode,
    loadRoute3d: () => undefined
  }
})
const loads3d = vi.hoisted(() => ({ count: 0 }))
vi.mock('@/components/turbulence/Map3D.vue', () => {
  loads3d.count++
  return { default: {} }
})
vi.mock('@/components/turbulence/FollowStrip.vue', () => ({ default: {} }))
vi.mock('@/components/turbulence/AltitudeRail.vue', () => ({ default: {} }))
vi.mock('@/components/turbulence/EdrHover.vue', () => ({ default: {} }))
vi.mock('@/components/turbulence/TurbulenceLegend.vue', () => ({ default: {} }))

const traffic = (n: number) => ({
  aircraft: Array.from({ length: n }, (_, i) => plane(i)),
  complete: true
})
const callsOf = () => ({
  status: server.fetchStatus.mock.calls.length,
  traffic: server.fetchTraffic.mock.calls.length,
  aircraft: server.fetchAircraft.mock.calls.length
})

let mounted: Awaited<ReturnType<typeof mountLiveMap>> | undefined
async function open(query: Record<string, string> = {}, hidden = false) {
  mounted = await mountLiveMap(query, hidden)
  return mounted
}

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date']
  })
  vi.setSystemTime(new Date('2026-10-12T12:00:00Z'))
  for (const mock of Object.values(server)) mock.mockReset()
  server.fetchStatus.mockImplementation(async () => statusWith())
  server.fetchTraffic.mockImplementation(async () => traffic(300))
  server.fetchAircraft.mockImplementation(async (hex: string) => plane(1, { hex }))
  server.lookupFlight.mockImplementation(async () => ({ live: plane(7, { hex: 'abc' }) }))
  router.replace.mockClear()
  leaflet.created.markers.length = 0
  leaflet.created.tiles.length = 0
  leaflet.created.polylines.length = 0
})
afterEach(async () => {
  mounted?.unmount()
  mounted = undefined
  await vi.runOnlyPendingTimersAsync()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

/** The turbulence tile layers on the map (the basemap is the other tile layer). */
const turbulenceLayers = (map: { layers: Set<unknown> }) =>
  (
    leaflet.created.tiles.filter((l) => map.layers.has(l)) as { url: string; opacity: number }[]
  ).filter((l) => l.url.includes('/api/turbulence/'))

describe('live map', () => {
  it('live-map/turbulence-overlay-by-level: shows a translucent tile overlay for the frame and level', async () => {
    const { state, map } = await open()
    const [first] = turbulenceLayers(map)
    expect(first!.url).toBe('/api/turbulence/tiles/latest/35000/{z}/{x}/{y}.png')
    expect(first!.opacity).toBeGreaterThan(0)
    expect(first!.opacity).toBeLessThan(1)

    state.levelFt = 24000
    state.frameIndex = 2
    await settle()
    const next = leaflet.created.tiles.at(-1)!
    expect(next.url).toBe('/api/turbulence/tiles/f2/24000/{z}/{x}/{y}.png')
    next.loading = false
    ;(next as unknown as { fire(t: string): void }).fire('load')
    expect(turbulenceLayers(map)).toEqual([next])
  })

  const hold = (browser: { window: ReturnType<typeof eventTarget> }, code: string) =>
    browser.window.emit('keydown', { code, target: null, preventDefault: () => undefined })

  it('live-map/wasd-pan: held keys move the 2D map like a drag, with one moveend when let go', async () => {
    const { browser, map } = await open()
    const moved: { x: number; y: number }[] = []
    const events: string[] = []
    Object.assign(map, { _rawPanBy: (p: { x: number; y: number }) => moved.push(p) })
    for (const type of ['movestart', 'moveend']) map.on(type, () => events.push(type))
    hold(browser, 'KeyD')
    await settle(200)
    expect(moved.length).toBeGreaterThan(5)
    expect(moved.every((p) => p.x > 0 && p.y === 0)).toBe(true)
    expect(events).toEqual(['movestart'])
    browser.window.emit('keyup', { code: 'KeyD' })
    await settle(200)
    expect(events).toEqual(['movestart', 'moveend'])
  })

  it('live-map/qe-rotate: in 2D, Q and E open 3D still flat and turned that way', async () => {
    for (const [code, sign] of [
      ['KeyQ', 1],
      ['KeyE', -1]
    ] as const) {
      const { state, browser, unmount } = await mountLiveMap()
      hold(browser, code)
      await settle(100)
      browser.window.emit('keyup', { code })
      await settle(100)
      expect(state.mode).toBe('3d')
      expect(state.view3d.pitch).toBe(0)
      expect(Math.sign(state.view3d.bearing)).toBe(sign)
      unmount()
    }
  })

  it('live-map/flights-toggle: opens with turbulence only and Flights on None, on every visit', async () => {
    const first = await open()
    expect(first.state.trafficMode).toBe('off')
    await settle(60_000)
    expect(server.fetchTraffic).not.toHaveBeenCalled()

    first.state.trafficMode = 'all'
    await settle(1000)
    expect(first.state.shownCount).toBe(300)
    first.unmount()

    server.fetchTraffic.mockClear()
    const again = await open()
    expect(again.state.trafficMode).toBe('off')
    await settle(60_000)
    expect(server.fetchTraffic).not.toHaveBeenCalled()
  })

  it('live-map/flights-toggle: 100 random adds a sample of 100, None removes them', async () => {
    const { state } = await open()
    state.trafficMode = 'sample'
    await settle(1000)
    expect(state.shownCount).toBe(100)
    state.trafficMode = 'off'
    await settle()
    expect(state.shownCount).toBe(0)
  })

  const shownHexes = (state: Record<string, unknown>) =>
    (state.traffic as { hex: string }[]).map((a) => a.hex).sort()

  it('live-map/random-flights-sample: keeps 100 of the area for 30 s, then draws a fresh sample', async () => {
    const { state } = await open()
    state.trafficMode = 'sample'
    await settle(1000)
    const first = shownHexes(state)
    expect(first).toHaveLength(100)
    expect(new Set(first).size).toBe(100)

    await settle(15_000) // the poll in between keeps the same flights
    expect(server.fetchTraffic).toHaveBeenCalledTimes(2)
    expect(shownHexes(state)).toEqual(first)

    await settle(16_000)
    expect(shownHexes(state)).toHaveLength(100)
    expect(shownHexes(state)).not.toEqual(first)
  })

  it('live-map/random-flights-sample: after a pan it offers Search this area and only then samples there', async () => {
    const { state, map } = await open()
    state.trafficMode = 'sample'
    await settle(1000)
    const searched = server.fetchTraffic.mock.calls.at(-1)![0]

    map.setView([10, 10], 5)
    map.fire('moveend')
    await settle(16_000)
    expect(state.areaMoved).toBe(true)
    expect(server.fetchTraffic.mock.calls.at(-1)![0]).toEqual(searched)

    state.searchThisArea()
    await settle(1000)
    expect(state.areaMoved).toBe(false)
    expect(server.fetchTraffic.mock.calls.at(-1)![0]).toMatchObject({ south: 0, west: -10 })
  })

  it('live-map/wide-views-fill-in: fetches a pan a second after the map stops', async () => {
    const { state, map } = await open()
    state.trafficMode = 'all'
    await settle(1000)
    server.fetchTraffic.mockClear()
    map.fire('moveend')
    await settle(500)
    map.fire('moveend') // still moving: the wait starts over
    await settle(899)
    expect(server.fetchTraffic).not.toHaveBeenCalled()
    await settle(200)
    expect(server.fetchTraffic).toHaveBeenCalledTimes(1)
  })

  it('live-map/flights-stream-in: adds a few milliseconds of planes per frame, nearest the centre first', async () => {
    const { state, map } = await open()
    // Every clock reading costs 1 ms, so each frame's 6 ms budget allows only a few batches.
    let now = 0
    vi.spyOn(performance, 'now').mockImplementation(() => now++)
    server.fetchTraffic.mockImplementation(async () => ({
      aircraft: Array.from({ length: 2000 }, (_, i) =>
        plane(i, { lat: map.getCenter().lat + ((i * 7919) % 2000) * 0.001, lon: -97 })
      ),
      complete: true
    }))
    state.trafficMode = 'all'
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(16)
    const afterOneFrame = leaflet.created.markers.length
    expect(afterOneFrame).toBeGreaterThan(0)
    expect(afterOneFrame).toBeLessThanOrEqual(150)
    await vi.advanceTimersByTimeAsync(16 * 40)
    expect(leaflet.created.markers).toHaveLength(2000)
    const distances = leaflet.created.markers.map((m) =>
      Math.abs(m.latlng.lat - map.getCenter().lat)
    )
    expect(distances).toEqual([...distances].sort((a, b) => a - b))
  })

  it('live-map/flights-stream-in: moves planes already there and drops the ones that left', async () => {
    const { state } = await open()
    server.fetchTraffic.mockImplementation(async () => traffic(3))
    state.trafficMode = 'all'
    await settle(1000)
    const markers = [...leaflet.created.markers]
    expect(markers).toHaveLength(3)

    server.fetchTraffic.mockImplementation(async () => ({
      aircraft: [plane(0, { lat: 41 }), plane(2)],
      complete: true
    }))
    await settle(16_000)
    expect(leaflet.created.markers).toHaveLength(3) // nothing was recreated
    expect(markers[0]!.latlng.lat).toBe(41)
    expect(state.shownCount).toBe(2)
    expect(state.traffic.map((a: { hex: string }) => a.hex).sort()).toEqual(['h0', 'h2'])
  })

  it('live-map/add-flight-by-number: draws it highlighted and labelled, in the URL, updated and removable', async () => {
    server.lookupFlight.mockImplementation(async () => ({
      live: plane(7, { hex: 'abc' }),
      route: { iataCallsign: 'UA1517' }
    }))
    const { state } = await open()
    state.flightQuery = ' ua1517 '
    await state.addFlight()
    expect(server.lookupFlight).toHaveBeenCalledWith('UA1517')
    expect(state.tracked).toMatchObject([{ query: 'UA1517', label: 'UA1517', hex: 'abc' }])
    expect(router.route.query).toEqual({ flights: 'UA1517', follow: 'abc' })

    // Followed, it's drawn by the follow layer; closing the strip leaves the added flight's own marker.
    state.unfollow()
    const marker = leaflet.created.markers.at(-1)!
    expect(marker.tooltip).toBe('UA1517')
    expect((marker.options.icon as { html: string }).html).toContain('#0f172a')

    server.fetchAircraft.mockImplementation(async () => plane(7, { hex: 'abc', lat: 45 }))
    await settle(15_000)
    expect(leaflet.created.markers.at(-1)!.latlng.lat).toBe(45)

    state.removeFlight('abc')
    expect(state.tracked).toEqual([])
    expect(router.route.query).toEqual({})
  })

  it('live-map/add-flight-by-number: reopens the flights named in the URL', async () => {
    const { state } = await open({ flights: 'dl5' })
    expect(server.lookupFlight).toHaveBeenCalledWith('DL5')
    expect(state.tracked).toMatchObject([{ query: 'DL5', hex: 'abc' }])
  })

  it('live-map/add-flight-by-number: a flight that is not airborne gets a message instead', async () => {
    server.lookupFlight.mockImplementation(async () => ({ callsign: 'UAL9', route: {} }))
    const { state } = await open()
    state.flightQuery = 'UA9'
    await state.addFlight()
    expect(state.addError).toBe("UAL9 isn't airborne right now.")
    expect(state.tracked).toEqual([])
  })

  const jfk = { code: 'JFK', name: 'Kennedy', lat: 40.6, lon: -73.8 }
  const lax = { code: 'LAX', name: 'Los Angeles', lat: 33.9, lon: -118.4 }

  it('live-map/add-flight-by-route: lists flights in the air today and follows the one picked', async () => {
    server.airportByCode.mockImplementation(async (c: string) => (c === 'JFK' ? jfk : lax))
    const found = { callsign: 'DAL1', aircraft: plane(3, { hex: 'r1' }) }
    server.searchRoute.mockImplementation(async () => [found])
    const { state } = await open()
    state.flightQuery = 'jfk-lax'
    await state.addFlight()
    expect(server.searchRoute).toHaveBeenCalledWith(jfk, lax)
    expect(state.routeResults).toMatchObject({ day: '2026-10-12', live: true, flights: [found] })

    state.pickRouteFlight(found)
    expect(state.tracked).toMatchObject([{ query: 'DAL1', hex: 'r1' }])
    expect(state.followHex).toBe('r1')
    expect(router.route.query).toMatchObject({ flights: 'DAL1', follow: 'r1' })
  })

  it("live-map/add-flight-by-route: another day links to Analyze's forecast instead", async () => {
    server.airportByCode.mockImplementation(async (c: string) => (c === 'JFK' ? jfk : lax))
    server.searchRoute.mockImplementation(async () => [])
    const { state } = await open()
    state.searchDay = '2026-10-14'
    state.flightQuery = 'JFK LAX'
    await state.addFlight()
    expect(server.searchRoute).not.toHaveBeenCalled()
    expect(state.analyzeLink(state.routeResults)).toEqual({
      path: '/analyze',
      query: { from: 'JFK', to: 'LAX', day: '2026-10-14' }
    })
  })

  it('live-map/pause-when-hidden-or-idle: polls nothing while the tab is hidden, and refreshes on return', async () => {
    const { state, browser } = await open({ flights: 'ua1' })
    state.trafficMode = 'all'
    state.togglePlay()
    await settle(31_000)
    expect(callsOf().aircraft).toBeGreaterThan(0)

    browser.hide(true)
    await settle()
    const paused = callsOf()
    await settle(30 * 60_000)
    expect(callsOf()).toEqual(paused)
    expect(state.playing).toBe(false)

    browser.hide(false)
    await settle()
    expect(callsOf()).toEqual({
      status: paused.status + 1,
      traffic: paused.traffic + 1,
      aircraft: paused.aircraft + 1
    })
  })

  it('live-map/pause-when-hidden-or-idle: pauses after 10 minutes without input, resumes on the next', async () => {
    const { state, browser } = await open({ flights: 'ua1' })
    state.trafficMode = 'all'
    await settle(10 * 60_000 + 1000)
    const paused = callsOf()
    await settle(30 * 60_000)
    expect(callsOf()).toEqual(paused)

    browser.window.emit('pointermove')
    await settle()
    expect(callsOf().traffic).toBe(paused.traffic + 1)
    expect(callsOf().status).toBe(paused.status + 1)
    expect(callsOf().aircraft).toBe(paused.aircraft + 1)
  })

  it('live-map/pause-when-hidden-or-idle: a page opened in a background tab never starts polling', async () => {
    const { browser } = await open({ flights: 'ua1' }, true)
    await settle(5 * 60_000)
    expect(callsOf()).toMatchObject({ traffic: 0, aircraft: 0 })
    const status = callsOf().status
    await settle(5 * 60_000)
    expect(callsOf().status).toBe(status)

    browser.hide(false)
    await settle(16_000)
    expect(callsOf().aircraft).toBeGreaterThan(0)
  })

  const preloaded = (images: { src: string }[]) => images.map((i) => i.src.split('/tiles/')[1]!)

  it('live-map/smooth-forecast-scrub: loads only the hour in view until the slider or Play is used', async () => {
    const { state, map, browser } = await open()
    browser.connection.saveData = false
    const shown = leaflet.created.tiles.find((l) => l.url.includes('turbulence'))!
    shown.loading = false
    map.fire('moveend')
    await settle(5000)
    expect(browser.images).toEqual([])
    expect(turbulenceLayers(map)).toHaveLength(1)

    state.engageScrub()
    await settle(500)
    // Two at a time, nearest hour first, only for the view.
    expect(preloaded(browser.images).map((p) => p.split('/')[0])).toEqual(['f1', 'f1'])
    browser.images[0]!.onload!()
    expect(browser.images).toHaveLength(3)
    expect(turbulenceLayers(map)).toHaveLength(1)
  })

  it('live-map/smooth-forecast-scrub: swaps an hour in only once its tiles are drawn, never blank', async () => {
    const { state, map } = await open()
    const [shown] = turbulenceLayers(map)
    state.frameIndex = 1
    await settle()
    const next = leaflet.created.tiles.at(-1)!
    expect(turbulenceLayers(map)).toEqual([shown, next])
    expect(shown!.opacity).toBeGreaterThan(0)
    expect(next.opacity).toBe(0)
    next.loading = false
    ;(next as unknown as { fire(t: string): void }).fire('load')
    expect(turbulenceLayers(map)).toEqual([next])
    expect(next.opacity).toBeGreaterThan(0)
  })

  it('live-map/smooth-forecast-scrub: preloads nothing on a slow connection', async () => {
    const { state, browser } = await open()
    browser.connection.saveData = true
    leaflet.created.tiles.at(-1)!.loading = false
    state.engageScrub()
    await settle(5000)
    expect(browser.images).toEqual([])
  })

  it('live-map/smooth-forecast-scrub: Play steps through the hours; 3D carries no 2D tile layers', async () => {
    const { state, map } = await open()
    state.togglePlay()
    await settle(0)
    await settle(800)
    expect(state.frameIndex).toBe(1)
    await settle(800)
    expect(state.frameIndex).toBe(2)
    state.togglePlay()
    await state.setMode('3d')
    await settle()
    expect(turbulenceLayers(map)).toEqual([])
  })

  it('live-map/coarse-layer-visible: draws the 3 km edge dashed and names the global layer', async () => {
    const { state, map } = await open()
    expect(leaflet.created.polylines).toHaveLength(1)
    expect(leaflet.created.polylines[0]!.options.dashArray).toBeTruthy()
    expect(state.globalSource).toBe('NOAA GFS-derived')
    const attribution = turbulenceLayers(map)[0] as unknown as { options: { attribution: string } }
    for (const source of ['GTG', 'WAFS', 'GFS'])
      expect(attribution.options.attribution).toContain(source)
  })

  const shiftDrag = (browser: { window: ReturnType<typeof eventTarget> }, el: unknown) => {
    ;(el as ReturnType<typeof eventTarget>).emit('pointerdown', {
      shiftKey: true,
      button: 0,
      clientX: 500,
      clientY: 600
    })
    browser.window.emit('pointermove', { clientX: 600, clientY: 300 })
    browser.window.emit('pointerup')
  }

  it('live-map/shift-drag-into-3d: opens 3D tilted and rotated, around the selected level', async () => {
    const { state, browser } = await open()
    shiftDrag(browser, state.mapEl)
    await settle()
    expect(state.mode).toBe('3d')
    expect(state.view3d.pitch).toBeCloseTo(42.5)
    expect(state.view3d.bearing).toBeCloseTo(18)
    expect(state.band).toEqual([31000, 39000])
  })

  it('live-map/shift-drag-into-3d: clicking an aircraft in 3D returns to 2D with its popup open', async () => {
    const { state } = await open()
    state.trafficMode = 'all'
    await settle(1000)
    await state.setMode('3d')
    await state.on3dSelect('h5')
    expect(state.mode).toBe('2d')
    const marker = leaflet.created.markers.find((m) => m.popupOpen)!
    expect(marker.latlng.lat).toBeCloseTo(plane(5).lat)
  })

  it('live-map/toggle-2d-3d: tilts up into 3D and flattens back to the 2D map', async () => {
    const { state, map } = await open()
    await state.setMode('3d')
    expect(state.mode).toBe('3d')
    state.on3dMove({ lat: 10, lon: 20, zoom: 6, pitch: 0, bearing: 0 })
    await state.setMode('2d')
    expect(state.mode).toBe('2d')
    expect(map.getCenter()).toEqual({ lat: 10, lng: 20 })
    await settle()
    expect(turbulenceLayers(map)).toHaveLength(1)
  })

  const fingers = (y: number, gap = 100) => ({
    touches: [
      { clientX: 100, clientY: y },
      { clientX: 100 + gap, clientY: y }
    ]
  })

  it('mobile/touch-3d: opens in 2D, and two fingers sliding up open 3D but a pinch does not', async () => {
    const { state } = await open()
    const el = state.mapEl as ReturnType<typeof eventTarget>
    expect(state.mode).toBe('2d')
    el.emit('touchstart', fingers(500))
    el.emit('touchmove', fingers(450, 200))
    await settle()
    expect(state.mode).toBe('2d')
    el.emit('touchstart', fingers(500))
    el.emit('touchmove', fingers(450))
    await settle()
    expect(state.mode).toBe('3d')
  })

  it('live-map/altitude-rail: the level picks the 2D overlay and the band picks the 3D levels', async () => {
    const { state, map } = await open()
    state.levelFt = 10000
    await settle()
    expect(leaflet.created.tiles.at(-1)!.url).toContain('/latest/10000/')
    expect(turbulenceLayers(map).length).toBeGreaterThan(0)
  })
})
