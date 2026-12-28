/**
 * The live map's script with the server faked: `server` holds the API mocks, `mountLiveMap` mounts the real
 * LiveMapView setup. Test files mock the modules (vi.mock is per file) and share the rest here.
 */
import { nextTick } from 'vue'
import { vi } from 'vitest'
import type { AircraftView } from '@/api/turbulence'
import { fakeBrowser, fakeElement, mountScript } from './harness'
import { fakeLeaflet } from './fakeLeaflet'

/** vi.resetModules re-evaluates this file, and the mocks import it again: the fakes must be the same ones. */
function shared() {
  return {
    leaflet: fakeLeaflet(),
    server: {
      fetchStatus: vi.fn(),
      fetchTraffic: vi.fn(),
      fetchAircraft: vi.fn(),
      lookupFlight: vi.fn(),
      searchRoute: vi.fn(),
      airportByCode: vi.fn()
    },
    router: {
      route: { query: {} as Record<string, string> },
      replace: vi.fn(),
      push: vi.fn()
    }
  }
}
const global = globalThis as typeof globalThis & { __liveMap?: ReturnType<typeof shared> }
export const { leaflet, server, router } = (global.__liveMap ??= shared())

export function plane(i: number, over: Partial<AircraftView> = {}): AircraftView {
  return {
    hex: `h${i}`,
    callsign: `TST${i}`,
    lat: 39.5 + (i % 90) * 0.01,
    lon: -97 + Math.floor(i / 90) * 0.01,
    altitudeFt: 35000,
    onGround: false,
    trackDeg: 90,
    aircraftClass: 'Medium',
    category: 'Smooth',
    ...over
  }
}

const inHours = (h: number) => new Date(Date.now() + h * 3600_000).toISOString()

export function statusWith(forecastHours = 3) {
  return {
    nowcast: {
      id: 'now1',
      kind: 'nowcast',
      validTime: inHours(0),
      issued: inHours(0),
      levelsFt: []
    },
    forecast: Array.from({ length: forecastHours }, (_, i) => ({
      id: `f${i + 1}`,
      kind: 'forecast',
      validTime: inHours(i + 1),
      issued: inHours(0),
      levelsFt: []
    })),
    coverage: { south: 20, west: -130, north: 50, east: -60 },
    gtgOutline: [
      [20, -130],
      [50, -60]
    ],
    global: { source: 'x', method: 'x', resolutionKm: 28, issued: inHours(0), validTimes: [] },
    thresholds: {}
  }
}

/** LiveMapView's `<script setup>` bindings: the tests reach into them by name. */
type State = Record<string, any>

export async function mountLiveMap(query: Record<string, string> = {}, hidden = false) {
  const browser = fakeBrowser()
  browser.document.visibilityState = hidden ? 'hidden' : 'visible'
  router.route.query = { ...query }
  router.replace.mockImplementation((to: { query: Record<string, string | undefined> }) => {
    router.route.query = JSON.parse(JSON.stringify(to.query))
  })
  // Fresh module state (page activity, mobile flag) for each mount.
  vi.resetModules()
  const view = await import('@/views/LiveMapView.vue')
  const mounted = await mountScript<State>(view.default, {}, ['mapEl', 'topLeftEl'])
  await settle()
  const map = leaflet.created.maps.at(-1)!
  return { ...mounted, browser, map }
}

/** Lets promises and watchers run, and animation frames with them. */
export async function settle(ms = 100) {
  await nextTick()
  await vi.advanceTimersByTimeAsync(ms)
  await nextTick()
}

export { fakeElement }
