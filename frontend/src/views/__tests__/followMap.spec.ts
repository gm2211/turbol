/** Following a flight on the live map: the real LiveMapView over a Leaflet that only records what it is asked. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { reactive } from 'vue'
import type { LiveFlightUpdate } from '@/api/follow'
import type { RoutePoint } from '@/api/flights'
import type { TurbulenceCategory } from '@/api/turbulence'
import { categoryColors } from '@/api/turbulence'
import { fire, mount, prepare, settle, stub, textOf } from '@/__tests__/mount'

const leaflet = vi.hoisted(() => {
  const maps: any[] = []
  const groups: any[] = []
  /** A layer that remembers what it was made with and answers every Leaflet method, chainably. */
  function layer(kind: string, args: any[] = []): any {
    const calls: Record<string, any[][]> = {}
    const target: any = { kind, args, calls, items: [] as any[] }
    const proxy: any = new Proxy(target, {
      get(t, key: string) {
        if (key in t) return t[key]
        if (key === 'then') return undefined
        return (...a: any[]) => {
          ;(calls[key] ??= []).push(a)
          if (key === 'addTo') a[0]?.items?.push(proxy)
          if (key === 'clearLayers') t.items.length = 0
          return proxy
        }
      }
    })
    return proxy
  }
  function map() {
    const m = layer('map')
    // Where the view is: what's inside the padded bounds decides whether the map pans after the plane.
    const view = { center: [39.5, -97] as [number, number], zoom: 5 }
    m.view = view
    m.setView = (c: [number, number], z: number) => {
      ;(m.calls.setView ??= []).push([c, z])
      view.center = c
      view.zoom = z
      return m
    }
    m.panTo = (c: [number, number]) => {
      ;(m.calls.panTo ??= []).push([c])
      view.center = c
      return m
    }
    m.getZoom = () => view.zoom
    m.getCenter = () => ({ lat: view.center[0], lng: view.center[1] })
    m.getBounds = () => ({
      pad: () => ({
        contains: ([lat, lon]: [number, number]) =>
          Math.abs(lat - view.center[0]) < 2 && Math.abs(lon - view.center[1]) < 2
      })
    })
    maps.push(m)
    return m
  }
  const L = {
    map,
    maps,
    groups,
    canvas: () => layer('canvas'),
    layerGroup: () => {
      const g = layer('group')
      groups.push(g)
      return g
    },
    tileLayer: (...a: any[]) => layer('tile', a),
    polyline: (...a: any[]) => layer('polyline', a),
    marker: (...a: any[]) => layer('marker', a),
    circleMarker: (...a: any[]) => layer('circle', a),
    control: { zoom: () => layer('control') },
    divIcon: (o: any) => ({ options: o }),
    point: (x: number, y: number) => ({ x, y }),
    latLngBounds: () => layer('bounds'),
    CircleMarker: { extend: () => class {} }
  }
  return L
})

const api = vi.hoisted(() => ({ lookupFlight: vi.fn(), fetchStatus: vi.fn() }))
const map3d = vi.hoisted(() => ({ props: {} as Record<string, unknown> }))
const nav = vi.hoisted(() => ({ route: undefined as any, replace: vi.fn(), push: vi.fn() }))

vi.hoisted(() => {
  const listeners = { addEventListener: () => undefined, removeEventListener: () => undefined }
  Object.assign(globalThis, {
    window: Object.assign(globalThis, {
      matchMedia: () => ({ matches: (globalThis as any).__mobile ?? false, ...listeners })
    }),
    document: {
      ...listeners,
      visibilityState: 'visible',
      documentElement: { classList: { toggle: () => undefined } },
      getElementById: () => null,
      createElement: () => ({ style: {} })
    },
    ResizeObserver: class {
      observe() {}
      disconnect() {}
    },
    location: { href: 'http://localhost/map' },
    CSS: { supports: () => false },
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => undefined,
    ...listeners
  })
})

vi.mock('leaflet', () => ({ default: leaflet }))
vi.mock('vue-router', () => ({
  useRoute: () => nav.route,
  useRouter: () => ({ replace: nav.replace, push: nav.push })
}))
vi.mock('@/api/flights', async (original) => ({
  ...(await original<typeof import('@/api/flights')>()),
  lookupFlight: api.lookupFlight
}))
vi.mock('@/api/turbulence', async (original) => ({
  ...(await original<typeof import('@/api/turbulence')>()),
  fetchStatus: api.fetchStatus,
  prefetchVolume: async () => undefined
}))
vi.mock('@/components/turbulence/Map3D.vue', async () => {
  const { defineComponent, h } = await import('vue')
  return {
    default: defineComponent({
      inheritAttrs: false,
      setup(_props, { attrs, expose }) {
        expose({ tiltUp: async () => undefined, panBy: () => undefined })
        return () => {
          map3d.props = { ...attrs }
          return h('Map3D')
        }
      }
    })
  }
})
vi.mock('@/util/network', () => ({
  fineForOneOffs: () => false,
  goodConnection: () => false,
  onConnectionChange: () => () => undefined
}))

const LiveMapView = (await import('@/views/LiveMapView.vue')).default

const children = ['FollowStrip', 'TurbulenceLegend', 'AltitudeRail', 'EdrHover']
const seen: Record<string, Record<string, any>> = {}
let mounted: ReturnType<typeof mount> | undefined

async function open(query: Record<string, string> = {}) {
  nav.route = reactive({ path: '/map', query })
  nav.replace.mockImplementation((to: { query: Record<string, string> }) => {
    nav.route.query = to.query
  })
  mounted = mount(
    prepare(
      LiveMapView,
      Object.fromEntries(children.map((n) => [n, stub(n, seen)]))
    )
  )
  await settle()
  return mounted
}

const aircraft = (hex: string, lat = 40, lon = -74) => ({
  hex,
  callsign: `CS${hex}`,
  lat,
  lon,
  altitudeFt: 36_400,
  onGround: false,
  trackDeg: 90,
  category: 'Smooth' as const
})

const point = (lat: number, category: TurbulenceCategory) =>
  ({ lat, lon: -74, category }) as RoutePoint

function update(
  hex: string,
  lat: number,
  points: RoutePoint[],
  extra: Partial<LiveFlightUpdate> = {}
): LiveFlightUpdate {
  return {
    time: '2026-12-27T12:00:00Z',
    status: 'tracking',
    aircraftClass: 'Medium',
    usingRoute: false,
    aircraft: aircraft(hex, lat),
    upcoming: { headline: '', nowCategory: 'Light', worstNextHour: 'Moderate' },
    ahead: { points } as never,
    ...extra
  }
}

const tags = (w: ReturnType<typeof mount>, tag: string) => w.all((n) => n.tag === tag)
const strip = () => seen.FollowStrip!
const mapOf = () => leaflet.maps.at(-1)
/** The layer group the followed flight is drawn on: the last the page made. */
const followLayer = () => leaflet.groups.at(-1)
const drawn = (kind: string) => followLayer().items.filter((i: any) => i.kind === kind)
const followed = () => (tags(mounted!, 'FollowStrip')[0]?.props.hex as string) ?? undefined
const sendUpdate = async (u: LiveFlightUpdate) => {
  strip().onUpdate(u)
  await settle()
}

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  api.lookupFlight.mockReset()
  api.fetchStatus.mockReset()
  api.fetchStatus.mockRejectedValue(new Error('offline'))
  nav.replace.mockReset()
  for (const k of Object.keys(seen)) delete seen[k]
})
afterEach(() => {
  mounted?.unmount()
  ;(globalThis as any).__mobile = false
})

describe('following on the live map', () => {
  it('follow-flight/follow-on-live-map: adding a flight follows it and puts it in the URL', async () => {
    api.lookupFlight.mockResolvedValue({ query: 'UA1517', live: aircraft('abc123') })
    const w = await open()
    expect(tags(w, 'FollowStrip')).toHaveLength(0)
    const box = tags(w, 'v-text-field')[0]!
    await fire(box, 'update:modelValue', 'ua1517')
    await fire(tags(w, 'form')[0]!, 'submit', { preventDefault: () => undefined })
    await settle()
    expect(followed()).toBe('abc123')
    expect(nav.route.query.follow).toBe('abc123')
    expect(nav.route.query.flights).toBe('UA1517')
  })

  it('follow-flight/follow-on-live-map: tapping a flight’s chip follows it, and closing the strip stops', async () => {
    api.lookupFlight.mockImplementation(async (q: string) => ({
      query: q,
      live: aircraft(q.toLowerCase())
    }))
    const w = await open({ flights: 'AA1,BB2' })
    await settle()
    const chips = tags(w, 'v-chip')
    expect(chips.map(textOf)).toEqual(['CSaa1', 'CSbb2'])
    await fire(chips[1]!, 'click')
    expect(followed()).toBe('bb2')
    expect(nav.route.query.follow).toBe('bb2')
    strip().onClose()
    await settle()
    expect(tags(w, 'FollowStrip')).toHaveLength(0)
    expect(nav.route.query.follow).toBeUndefined()
  })

  it('follow-flight/follow-on-live-map: Follow in an aircraft’s popup follows it', async () => {
    api.lookupFlight.mockResolvedValue({ query: 'AA1', live: aircraft('aa1') })
    const w = await open({ flights: 'AA1' })
    await settle()
    const tracked = leaflet.groups.flatMap((g: any) => g.items).find((i: any) => i.kind === 'marker')
    const popup = String(tracked.calls.bindPopup[0][0])
    expect(popup).toContain('href="/map?follow=aa1"')
    expect(popup).toContain('data-follow="aa1"')
    const mapEl = w.all((n) => (n.listeners.click?.length ?? 0) > 0)[0]!
    const link = { dataset: { follow: 'aa1', route: '/map?follow=aa1' } }
    await fire(mapEl, 'click', {
      button: 0,
      target: { closest: () => link },
      preventDefault: () => undefined
    })
    expect(followed()).toBe('aa1')
  })

  it('follow-flight/follow-on-live-map: a link with ?follow= opens the map following that flight', async () => {
    await open({ follow: 'abc123' })
    expect(followed()).toBe('abc123')
  })

  it('follow-flight/follow-map-ribbon: the plane labelled, its trail, and the path ahead coloured by category', async () => {
    await open({ follow: 'abc' })
    const ahead = [point(40, 'Smooth'), point(41, 'Smooth'), point(42, 'Moderate'), point(43, 'Moderate')]
    await sendUpdate(update('abc', 40, ahead, { route: { iataCallsign: 'DL286' } as never }))
    const ribbon = () => drawn('polyline').filter((p: any) => !p.args[1].dashArray)
    expect(ribbon().map((p: any) => p.args[1].color)).toEqual([
      categoryColors.Smooth,
      categoryColors.Moderate
    ])
    // Runs share the point where the colour changes, so the ribbon has no gap.
    expect(ribbon()[0].args[0]).toEqual([
      [40, -74],
      [41, -74],
      [42, -74]
    ])
    expect(drawn('marker')[0].calls.bindTooltip[0][0]).toBe('DL286')
    expect(drawn('marker')[0].args[0]).toEqual([40, -74])
    // No trail from a single position.
    expect(drawn('polyline').filter((p: any) => p.args[1].dashArray)).toHaveLength(0)

    await sendUpdate(update('abc', 40.5, ahead))
    const trail = drawn('polyline').find((p: any) => p.args[1].dashArray)
    expect(trail.args[0]).toEqual([
      [40, -74],
      [40.5, -74]
    ])
    expect(drawn('marker')).toHaveLength(1)
  })

  it('follow-flight/follow-map-ribbon: centres once, then pans only near the edge, and sets the altitude once', async () => {
    await open({ follow: 'abc' })
    const map = mapOf()
    const views = () => map.calls.setView.length
    const before = views()
    await sendUpdate(update('abc', 40, []))
    expect(views()).toBe(before + 1)
    expect(map.calls.setView.at(-1)).toEqual([[40, -74], 7])
    // 36,400 ft: the rail's nearest 1,000 ft step.
    expect(seen.AltitudeRail!.level).toBe(36_000)

    await sendUpdate(update('abc', 41, []))
    expect(map.calls.panTo).toBeUndefined()
    await sendUpdate(
      update('abc', 45, [], { aircraft: { ...aircraft('abc', 45), altitudeFt: 20_000 } })
    )
    expect(map.calls.panTo).toEqual([[[45, -74]]])
    expect(views()).toBe(before + 1)
    expect(seen.AltitudeRail!.level).toBe(36_000)
    // An update about another flight is ignored.
    await sendUpdate(update('other', 10, []))
    expect(map.calls.panTo).toHaveLength(1)
  })

  it('follow-flight/follow-strip: the legend is hidden while the strip is open, and on phones the 2D/3D switch', async () => {
    for (const phone of [false, true]) {
      // Whether it's a phone is read once, as the app's modules load.
      ;(globalThis as any).__mobile = phone
      vi.resetModules()
      const View = (await import('@/views/LiveMapView.vue')).default
      const hidden = async (query: Record<string, string>) => {
        nav.route = reactive({ path: '/map', query })
        const w = mount(
          prepare(View, Object.fromEntries(children.map((n) => [n, stub(n, seen)])))
        )
        await settle()
        const off = ['TurbulenceLegend', 'v-btn-toggle'].map(
          (t) => tags(w, t)[0]!.style.display === 'none'
        )
        w.unmount()
        return off
      }
      expect(await hidden({})).toEqual([false, false])
      expect(await hidden({ follow: 'abc' })).toEqual([true, phone])
    }
  })
})

describe('an analyzed route in 3D', () => {
  const inHours = (h: number) => new Date(Date.now() + h * 3600_000).toISOString()
  const frame = (id: string, h: number) => ({ id, validTime: inHours(h), issued: inHours(0) })

  it('route-analysis/route-3d-exploration: ?view=3d&route3d=1 draws it in 3D, fitted, at its cruise level and its roughest hour', async () => {
    const points = [
      { lat: 40, lon: -74, altitudeFt: 0, edr: 0.02, time: inHours(1) },
      { lat: 50, lon: -40, altitudeFt: 36_800, edr: 0.3, time: inHours(5.1) },
      { lat: 45, lon: 8, altitudeFt: 36_800, edr: 0.1, time: inHours(8) }
    ]
    const route = { label: 'JFK → MXP · DL286', path: 'Geodesic', start: inHours(1), points }
    vi.stubGlobal('localStorage', { getItem: () => JSON.stringify(route), setItem: () => undefined })
    api.fetchStatus.mockResolvedValue({
      nowcast: frame('now', 0),
      forecast: [1, 2, 3, 4, 5, 6, 7, 8].map((h) => frame(`f${h}`, h)),
      thresholds: {}
    })
    await open({ view: '3d', route3d: '1' })
    await vi.waitFor(() => expect((map3d.props.frame as { id: string })?.id).toBe('f5'))
    expect(map3d.props.route).toEqual(route)
    expect(map3d.props['level-ft']).toBe(37_000)
    expect(map3d.props.band).toEqual([29_000, 41_000])
    expect(mapOf().calls.fitBounds).toHaveLength(1)
    // A reload keeps the route; only the one-off view switch leaves the URL.
    expect(nav.route.query.route3d).toBe('1')
    expect(nav.route.query.view).toBeUndefined()
    // Its close button hides it.
    ;(map3d.props.onClearRoute as () => void)()
    await settle()
    expect(map3d.props.route).toBeUndefined()
    expect(nav.route.query.route3d).toBeUndefined()
    vi.unstubAllGlobals()
  })
})
