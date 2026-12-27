import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { reactive, ref } from 'vue'
import type { RouteAnalysis, RoutePoint, Segment } from '@/api/flights'
import type { TurbulenceCategory } from '@/api/turbulence'
import { fire, hasClass, mount, prepare, settle, stub, textOf } from '@/__tests__/mount'

const api = vi.hoisted(() => ({
  analyzeFlight: vi.fn(),
  fetchSchedule: vi.fn(),
  fetchDatedFlight: vi.fn(),
  lookupFlight: vi.fn(),
  airportByCode: vi.fn(),
  fetchCorridor: vi.fn()
}))
const nav = vi.hoisted(() => ({
  route: undefined as unknown,
  push: vi.fn(),
  replace: vi.fn()
}))

vi.mock('@/api/flights', async (original) => ({
  ...(await original<typeof import('@/api/flights')>()),
  analyzeFlight: api.analyzeFlight,
  fetchSchedule: api.fetchSchedule,
  fetchDatedFlight: api.fetchDatedFlight,
  lookupFlight: api.lookupFlight,
  airportByCode: api.airportByCode
}))
vi.mock('@/api/turbulence', async (original) => ({
  ...(await original<typeof import('@/api/turbulence')>()),
  fetchStatus: () => Promise.reject(new Error('offline'))
}))
vi.mock('@/components/turbulence/corridor', async (original) => ({
  ...(await original<typeof import('@/components/turbulence/corridor')>()),
  fetchCorridor: api.fetchCorridor
}))
vi.mock('@/fly/downloads', () => ({
  downloads: { flights: ref([]), states: {}, download: vi.fn() },
  packStatus: vi.fn()
}))
vi.mock('leaflet', () => ({ default: { CircleMarker: { extend: () => class {} } } }))
vi.mock('vue-router', () => ({
  useRoute: () => nav.route,
  useRouter: () => ({ push: nav.push, replace: nav.replace })
}))

const AnalyzeView = (await import('@/views/AnalyzeView.vue')).default

const jfk = { code: 'JFK', name: 'John F. Kennedy', lat: 40.64, lon: -73.78, icao: 'KJFK' }
const mxp = { code: 'MXP', name: 'Malpensa', lat: 45.63, lon: 8.73, icao: 'LIMC' }

function point(k: number, category: TurbulenceCategory = 'Smooth'): RoutePoint {
  return {
    lat: 40 + k,
    lon: -73 + 10 * k,
    distanceKm: 800 * k,
    altitudeFt: 35000,
    minutesFromStart: 60 * k,
    time: new Date(Date.UTC(2026, 11, 28, 12 + k)).toISOString(),
    category,
    source: 'Forecast',
    nearGround: false
  }
}

const seg = (category: TurbulenceCategory, startMinute: number, endMinute: number): Segment => ({
  category,
  startMinute,
  endMinute
})

function analysis(extra: Partial<RouteAnalysis> = {}): RouteAnalysis {
  return {
    totalDistanceKm: 6400,
    durationMinutes: 480,
    start: '2026-12-28T12:00:00.000Z',
    cruiseAltitudeFt: 35000,
    aircraftClass: 'Heavy',
    points: [point(0), point(1), point(2, 'Moderate'), point(3), point(8)],
    segments: [
      seg('Smooth', 0, 100),
      seg('Light', 100, 120),
      seg('Moderate', 120, 140),
      seg('Smooth', 140, 480)
    ],
    summary: {
      verdict: 'Some bumps likely, worst around 2h05m into the flight.',
      worstCategory: 'Moderate',
      maxEdr: 0.22,
      worstMinute: 125,
      worstLat: 42,
      worstLon: -53,
      minutesByCategory: { Smooth: 440, Light: 20, Moderate: 20, NoData: 0 },
      percentByCategory: { Smooth: 91.6, Light: 4.2, Moderate: 4.2, NoData: 0 },
      coveragePercent: 100,
      notes: ['12% of the route is outside GTG coverage.']
    },
    dataSources: {
      nowcastValid: '2026-12-27T11:45:00Z',
      forecastIssued: '2026-12-27T06:00:00Z',
      forecastUntil: '2026-12-28T06:00:00Z',
      globalIssued: '2026-12-27T00:00:00Z'
    },
    path: { kind: 'greatCircle', description: 'Geodesic: the shortest path between the airports' },
    pathOptions: [
      { kind: 'filed', label: 'Filed plan', available: false, note: 'Not public' },
      { kind: 'average', label: 'Average of 3 past flights', available: true },
      { kind: 'flown', label: "DAL184's last track", available: false, note: 'Not seen' },
      { kind: 'greatCircle', label: 'Geodesic', available: true }
    ],
    ...extra
  }
}

const flight = (flightNumber: string, departure: string, hex?: string) => ({
  callsign: `X${flightNumber}`,
  flightNumber,
  airline: 'Delta',
  departure,
  arrival: departure,
  departureLocal: departure.slice(11, 16),
  arrivalLocal: '06:45',
  arrivalDayOffset: 1,
  codeshares: ['AF8833'],
  takeoff: departure,
  landing: departure,
  typeCode: 'B763',
  aircraftClass: 'Heavy' as const,
  hex,
  flownTakeoff: hex ? '2026-12-26T21:00:00Z' : undefined,
  source: 'timetable' as const
})

const seen: Record<string, Record<string, unknown>> = {}
let mounted: ReturnType<typeof mount> | undefined

async function open(query: Record<string, string> = {}) {
  nav.route = reactive({ path: '/analyze', query, fullPath: JSON.stringify(query) })
  mounted = mount(
    prepare(
      AnalyzeView,
      Object.fromEntries(
        [
          'AirportPicker',
          'DownloadedFlight',
          'DownloadedFlights',
          'RouteMap',
          'TimelineBar',
          'TurbulenceProfile',
          'CorridorProjections'
        ].map((n) => [n, stub(n, seen)])
      )
    )
  )
  await settle()
  return mounted
}

const byTag = (w: ReturnType<typeof mount>, tag: string) => w.all((n) => n.tag === tag)
const byClass = (w: ReturnType<typeof mount>, name: string) => w.all(hasClass(name))
const button = (w: ReturnType<typeof mount>, label: string) =>
  w.all((n) => (n.tag === 'button' || n.tag === 'v-btn') && textOf(n).includes(label))[0]!

async function type(w: ReturnType<typeof mount>, label: string, value: string) {
  const field = byTag(w, 'v-text-field').find((n) => String(n.props.label).startsWith(label))!
  await fire(field, 'update:modelValue', value)
}

async function analyzeTyped(w: ReturnType<typeof mount>, q: string) {
  await type(w, 'Flight number', q)
  await fire(button(w, 'Analyze'), 'click')
  await settle()
}

beforeEach(() => {
  vi.stubGlobal('window', globalThis)
  for (const f of Object.values(api)) f.mockReset()
  nav.push.mockReset()
  nav.replace.mockReset()
  for (const k of Object.keys(seen)) delete seen[k]
  api.analyzeFlight.mockImplementation(async () => analysis())
  api.fetchDatedFlight.mockResolvedValue(undefined)
  api.lookupFlight.mockImplementation(async (q: string) => ({
    query: q,
    callsign: q,
    route: { callsign: q, origin: jfk, destination: mxp }
  }))
  api.airportByCode.mockImplementation(async (c: string) => (c === 'JFK' ? jfk : mxp))
  api.fetchSchedule.mockResolvedValue({ flights: [], candidates: 0, slotsScanned: 0 })
  api.fetchCorridor.mockResolvedValue(undefined)
})
afterEach(() => {
  mounted?.unmount()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('the search pass', () => {
  it('route-analysis/boarding-pass-search: the toggle sits above a pass with From, To, the inputs and an Analyze stub', async () => {
    const w = await open()
    const form = byClass(w, 'form-card')[0]!
    expect(form.children.filter((c) => c.tag !== '#text' && c.tag !== '#comment')[0]!.tag).toBe(
      'v-btn-toggle'
    )
    const pass = byClass(w, 'pass')[0]!
    expect(byClass(w, 'code').map(textOf)).toEqual(['- - -', '- - -'])
    expect(textOf(pass)).toContain('Filled from the flight')
    const stubHalf = byClass(w, 'stub')[0]!
    expect(textOf(stubHalf)).toContain('Analyze')
    expect(byTag(w, 'v-text-field').map((n) => n.props.label)).toEqual([
      'Flight number or callsign (UA1517, DAL2105)',
      'Departs (local time)'
    ])
  })

  it('route-analysis/boarding-pass-search: From and To fill in from the looked-up flight, or the picked airports', async () => {
    const w = await open()
    await analyzeTyped(w, 'DL286')
    expect(byClass(w, 'code').map(textOf)).toEqual(['JFK', 'MXP'])
    expect(byClass(w, 'city').map(textOf)).toEqual(['John F. Kennedy', 'Malpensa'])

    await fire(byTag(w, 'v-btn-toggle')[0]!, 'update:modelValue', 'route')
    expect(byClass(w, 'code').map(textOf)).toEqual(['- - -', '- - -'])
    const [from, to] = byTag(w, 'AirportPicker')
    await fire(from!, 'update:modelValue', mxp)
    await fire(to!, 'update:modelValue', jfk)
    expect(byClass(w, 'code').map(textOf)).toEqual(['MXP', 'JFK'])
  })
})

describe('looking up a flight', () => {
  const dated = {
    flightNumber: 'DL286',
    airline: 'Delta Air Lines',
    origin: 'JFK',
    destination: 'MXP',
    departure: '2026-12-28T21:40:00.000Z',
    departureLocal: '16:40',
    arrivalLocal: '06:45',
    arrivalDayOffset: 1,
    codeshares: [],
    equipment: 'Boeing 767-300',
    scheduledOnDay: true,
    operatingDays: [],
    originPlace: jfk,
    destinationPlace: mxp
  }

  it('route-analysis/lookup-flight-by-number: the timetable decides the route, over what a callsign flew last', async () => {
    api.fetchDatedFlight.mockResolvedValue(dated)
    api.lookupFlight.mockResolvedValue({
      query: 'DL286',
      route: { callsign: 'DAL286', origin: { ...jfk, code: 'NRT' }, destination: mxp },
      live: { hex: 'abc', lat: 0, lon: 0 }
    })
    const w = await open()
    await analyzeTyped(w, 'dl286')
    expect(api.fetchDatedFlight.mock.calls[0]![0]).toBe('DL286')
    expect(textOf(byClass(w, 'flight-line')[0]!)).toContain('JFK 16:40 → MXP 06:45 +1')
    expect(textOf(byClass(w, 'flight-line')[0]!)).toContain('Boeing 767-300')
    const request = api.analyzeFlight.mock.calls[0]![0]
    expect([request.origin.code, request.destination.code]).toEqual(['JFK', 'MXP'])
    // The live aircraft belongs to another route, so it isn't drawn on this one.
    expect(seen.RouteMap!.aircraft).toBeUndefined()
  })

  it('route-analysis/lookup-flight-by-number: without a timetable it falls back to the lookup, and names another leg', async () => {
    api.lookupFlight.mockResolvedValue({
      query: 'DL286',
      callsign: 'DAL286',
      route: { callsign: 'DAL286', origin: jfk, destination: mxp },
      otherLeg: { hex: 'abc', lat: 0, lon: 0, altitudeFt: 31000, trackDeg: 90 }
    })
    const w = await open()
    await analyzeTyped(w, 'DL286')
    expect(textOf(byClass(w, 'flight-line')[0]!)).toContain('on another leg right now')
    expect(textOf(byClass(w, 'flight-line')[0]!)).toContain('FL310, heading E')
    expect(seen.RouteMap!.aircraft).toBeUndefined()
    expect(api.analyzeFlight.mock.calls[0]![0].callsign).toBe('DAL286')
  })

  it('route-analysis/lookup-flight-by-number: a live aircraft flying this route is drawn and can be followed', async () => {
    api.lookupFlight.mockResolvedValue({
      query: 'DAL286',
      callsign: 'DAL286',
      route: { callsign: 'DAL286', origin: jfk, destination: mxp },
      live: { hex: 'abc123', lat: 45, lon: -30, altitudeFt: 35000 }
    })
    const w = await open()
    await analyzeTyped(w, 'DAL286')
    expect((seen.RouteMap!.aircraft as { hex: string }).hex).toBe('abc123')
    expect(button(w, 'Follow live').props.to).toBe('/map?follow=abc123')
  })
})

describe('the route tab', () => {
  const flights = [
    flight('DL1', '2026-12-28T08:00:00.000Z'),
    flight('DL286', '2026-12-28T21:00:00.000Z', 'a1b2c3'),
    flight('AA198', '2026-12-28T23:00:00.000Z')
  ]
  const query = { from: 'JFK', to: 'MXP', day: '2026-12-28' }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 11, 28, 15, 0))
    api.fetchSchedule.mockResolvedValue({ flights, candidates: 3, slotsScanned: 0 })
  })

  it('route-analysis/route-flights-for-day: lists the day’s flights beside Any flight and analyzes the next one', async () => {
    const w = await open(query)
    const chips = byClass(w, 'fchip')
    expect(chips.map((c) => textOf(c).split(' ')[0])).toEqual(['Any', 'DL1', 'DL286', 'AA198'])
    expect(textOf(chips[2]!)).toContain('21:00 → 06:45 +1')
    expect(textOf(chips[2]!)).toContain('Delta · B763')
    expect(chips[2]!.props.title).toBe('Also sold as AF8833')
    const picked = api.analyzeFlight.mock.calls.at(-1)![0]
    expect(picked.flightNumber).toBe('DL286')
    expect(picked.departure).toBe(flights[1]!.takeoff)
    expect(picked.flown).toEqual({ hex: 'a1b2c3', takeoff: '2026-12-26T21:00:00Z' })
    expect(String(chips[2]!.props.class)).toContain('active')

    await fire(chips[0]!, 'click')
    const any = api.analyzeFlight.mock.calls.at(-1)![0]
    expect([any.flightNumber, any.callsign, any.flown]).toEqual([undefined, undefined, undefined])
  })

  it('route-analysis/route-flights-for-day: ?pick= chooses a flight by number', async () => {
    await open({ ...query, pick: 'AA198' })
    expect(api.analyzeFlight.mock.calls.at(-1)![0].flightNumber).toBe('AA198')
  })

  it('route-analysis/analysis-load-order: the flight list loads alongside the first analysis, and stops spinning when it arrives', async () => {
    let analyzed!: (a: RouteAnalysis) => void
    api.analyzeFlight.mockReturnValue(new Promise<RouteAnalysis>((r) => (analyzed = r)))
    let listed!: (s: unknown) => void
    api.fetchSchedule.mockReturnValue(new Promise((r) => (listed = r)))
    const w = await open(query)
    // Both are asked for while neither has answered.
    expect(api.analyzeFlight).toHaveBeenCalledTimes(1)
    expect(api.fetchSchedule).toHaveBeenCalledTimes(1)
    analyzed(analysis())
    await settle()
    expect(textOf(byClass(w, 'flights-head')[0]!)).toContain('Finding this route')
    api.analyzeFlight.mockReturnValue(new Promise(() => undefined))
    listed({ flights, candidates: 3, slotsScanned: 0 })
    await settle()
    // The picked flight's analysis is still on its way; the list's spinner is gone.
    expect(textOf(byClass(w, 'flights-head')[0]!)).not.toContain('Finding this route')
    expect(byClass(w, 'fchip')).toHaveLength(4)
  })
})

describe('paths', () => {
  it('route-analysis/flown-track-path: the picker shows every path, greys the unavailable and highlights the followed', async () => {
    const w = await open()
    await analyzeTyped(w, 'DL286')
    const chips = byClass(w, 'pchip')
    expect(chips.map((c) => textOf(c))).toEqual([
      'Filed plan Not public',
      'Average of 3 past flights',
      "DAL184's last track Not seen",
      'Geodesic'
    ])
    expect(chips.map((c) => Boolean(c.props.disabled))).toEqual([true, false, true, false])
    expect(chips.map((c) => String(c.props.class).includes('active'))).toEqual([
      false,
      false,
      false,
      true
    ])
    // Named on the verdict, the timeline and the map legend.
    expect(textOf(byClass(w, 'vp-stub')[0]!)).toContain('Along: Geodesic')
    expect(textOf(byClass(w, 'path-tag')[0]!)).toContain('along Geodesic')
    expect(seen.RouteMap!['path-label']).toBe('Geodesic: the shortest path between the airports')

    api.analyzeFlight.mockResolvedValue(
      analysis({ path: { kind: 'average', description: 'Average of 3 past flights’ tracks' } })
    )
    await fire(chips[1]!, 'click')
    await settle()
    expect(api.analyzeFlight.mock.calls.at(-1)![0].path).toBe('average')
    expect(textOf(byClass(w, 'vp-stub')[0]!)).toContain('Along: Average of 3 past flights')
  })

  it('route-analysis/flown-track-path: while tracks are pending the page asks again every 3 s and stops once they are in', async () => {
    vi.useFakeTimers()
    const pending = analysis({
      pathOptions: [
        { kind: 'average', label: 'Average of past flights', available: false, pending: true }
      ]
    })
    api.analyzeFlight.mockResolvedValueOnce(pending).mockResolvedValueOnce(pending)
    const w = await open()
    await analyzeTyped(w, 'DL286')
    expect(api.analyzeFlight).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(3000)
    expect(api.analyzeFlight).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(3000)
    expect(api.analyzeFlight).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(api.analyzeFlight).toHaveBeenCalledTimes(3)
  })

  it('route-analysis/analysis-load-order: a refresh of the same route does not fetch its corridor again', async () => {
    vi.useFakeTimers()
    const pending = analysis({
      pathOptions: [{ kind: 'average', label: 'Average', available: false, pending: true }]
    })
    api.analyzeFlight.mockResolvedValueOnce(pending)
    const w = await open()
    await analyzeTyped(w, 'DL286')
    expect(api.fetchCorridor).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(3000)
    expect(api.analyzeFlight).toHaveBeenCalledTimes(2)
    expect(api.fetchCorridor).toHaveBeenCalledTimes(1)
    // A different route does.
    api.analyzeFlight.mockResolvedValue(analysis({ points: [point(1), point(2), point(3)] }))
    await analyzeTyped(w, 'DL287')
    expect(api.fetchCorridor).toHaveBeenCalledTimes(2)
  })

  it('route-analysis/coverage-notes: while data is still loading the page analyzes again a minute later', async () => {
    vi.useFakeTimers()
    api.analyzeFlight.mockResolvedValueOnce(
      analysis({ dataSources: { loading: ['forecast'] }, pathOptions: [] })
    )
    const w = await open()
    await analyzeTyped(w, 'DL286')
    await vi.advanceTimersByTimeAsync(59_000)
    expect(api.analyzeFlight).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(api.analyzeFlight).toHaveBeenCalledTimes(2)
  })
})

describe('the verdict pass', () => {
  async function analyzed(a: RouteAnalysis = analysis()) {
    api.analyzeFlight.mockResolvedValue(a)
    const w = await open()
    await analyzeTyped(w, 'DL286')
    return w
  }
  const panes = (w: ReturnType<typeof mount>) => byClass(w, 'vp-pane')
  const shown = (w: ReturnType<typeof mount>) =>
    panes(w).map((p) => !String(p.props.class).split(' ').includes('off'))

  it('route-analysis/verdict-pass-tabs: a stub with the worst code and when, the sentence, then tabs Summary, Bumps, Calm', async () => {
    const w = await analyzed()
    const stubHalf = byClass(w, 'vp-stub')[0]!
    expect(byClass(w, 'vp-code').map(textOf)).toEqual(['MOD', '2h05'])
    expect(textOf(stubHalf)).toContain('Some bumps likely')
    expect(byTag(w, 'button').filter((b) => b.props.role === 'tab').map(textOf)).toEqual([
      'Summary',
      'Bumps',
      'Calm'
    ])
    // All panes stay in the tree (they share a cell), one at a time on show.
    expect(shown(w)).toEqual([true, false, false])
    expect(textOf(panes(w)[0]!)).toContain('6,400 km')
    expect(textOf(panes(w)[0]!)).toContain('8h 00m')
    expect(textOf(panes(w)[0]!)).toContain('FL350')
    expect(byClass(w, 'vp-worst')).toHaveLength(1)

    await fire(button(w, 'Bumps'), 'click')
    expect(shown(w)).toEqual([false, true, false])
    const stretches = () => panes(w)[1]!
    expect(textOf(stretches())).toContain('Moderate 1h 40m → 2h 20m')
    await fire(w.all(hasClass('vp-stretch'))[0]!, 'click')
    expect(seen.TimelineBar!['hover-minute']).toBe(120)
    expect(seen.RouteMap!.cursor).toBeDefined()

    await fire(button(w, 'Calm'), 'click')
    expect(shown(w)).toEqual([false, false, true])
    // Longest first, outside the first 20 and the last 30 minutes.
    expect(textOf(panes(w)[2]!)).toMatch(/5h 10m .*2h 20m → 7h 30m .*1h 20m .*20 min → 1h 40m/)
    expect(textOf(panes(w)[2]!)).toContain('outside GTG coverage')
  })

  it('route-analysis/verdict-pass-tabs: a smooth flight shows the flight time where the bump time would be', async () => {
    const a = analysis()
    const w = await analyzed({
      ...a,
      summary: { ...a.summary, worstCategory: 'Smooth', worstMinute: 10 }
    })
    expect(byClass(w, 'vp-code').map(textOf)).toEqual(['SMTH', '8h00'])
  })

  it('route-analysis/plain-language-verdict: the result leads with the server’s one sentence', async () => {
    const w = await analyzed()
    expect(textOf(byClass(w, 'verdict')[0]!)).toBe(
      'Some bumps likely, worst around 2h05m into the flight.'
    )
  })

  it('route-analysis/timeline-and-breakdown: segments, minutes and percentages, the worst point and the coloured map and profile', async () => {
    const a = analysis()
    const w = await analyzed(a)
    expect(seen.TimelineBar!.segments).toEqual(a.segments)
    expect(seen.TurbulenceProfile!.points).toEqual(a.points)
    expect(seen.RouteMap!.points).toEqual(a.points)
    expect(seen.RouteMap!.worst).toEqual([42, -53])
    expect(seen.RouteMap!['worst-label']).toBe('Worst forecast bump: Moderate at 2h 05m')
    const rows = byClass(w, 'vp-cat').map(textOf)
    expect(rows).toEqual([
      expect.stringMatching(/^Smooth 7h 20m 91.6 ?%$/),
      expect.stringMatching(/^Light 20 min 4.2 ?%$/),
      expect.stringMatching(/^Moderate 20 min 4.2 ?%$/)
    ])
  })

  it('route-analysis/aircraft-class-from-flight: a detected type shows read-only with its wing loading against an A320', async () => {
    const w = await analyzed(
      analysis({
        aircraftType: 'B763',
        aircraft: {
          typeCode: 'B763',
          aircraftClass: 'Heavy',
          wingLoadingKgM2: 561,
          factor: 0.81,
          basis: 'type'
        }
      })
    )
    const summary = textOf(panes(w)[0]!)
    expect(summary).toContain('B763 · Heavy')
    expect(summary).toContain('Wing loading 561 kg/m² · feels turbulence 19% less than an A320')
    // Read-only: no control to pick an aircraft anywhere on the page.
    expect(byTag(w, 'v-text-field').map((n) => String(n.props.label))).not.toContainEqual(
      expect.stringMatching(/aircraft/i)
    )
  })

  it('route-analysis/aircraft-class-from-flight: an assumed class says so and shows no Ride comparison', async () => {
    const w = await analyzed(
      analysis({ aircraft: { aircraftClass: 'Heavy', factor: 0.8, basis: 'assumed' } })
    )
    expect(textOf(panes(w)[0]!)).toContain('Widebody (assumed)')
    expect(textOf(panes(w)[0]!)).not.toContain('Ride:')
  })

  it('route-analysis/coverage-notes: the notes and a data sources line naming the global GFS cycle', async () => {
    const w = await analyzed()
    const footnote = textOf(byClass(w, 'vp-foot')[0]!)
    expect(footnote).toContain('12% of the route is outside GTG coverage.')
    expect(footnote).toContain('WAFS + NOAA GFS (~28 km), cycle 00:00Z')
  })

  it('route-analysis/route-3d-exploration: Explore in 3D hands the route over in local storage and opens the map', async () => {
    const stored = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      setItem: (k: string, v: string) => stored.set(k, v),
      getItem: (k: string) => stored.get(k) ?? null
    })
    const w = await analyzed()
    await fire(w.all((n) => n.tag === 'v-btn' && textOf(n) === '3D')[0]!, 'click')
    expect(nav.push).toHaveBeenCalledWith('/map?view=3d&route3d=1')
    const { loadRoute3d } = await import('@/api/flights')
    const saved = loadRoute3d()!
    expect(saved.label).toContain('JFK → MXP')
    expect(saved.path).toBe('Geodesic: the shortest path between the airports')
    expect(saved.points).toEqual(analysis().points)
    expect(saved.aircraftFactor).toBe(0.8)
  })
})

describe('index.html', () => {
  const scripts = [
    ...readFileSync(new URL('../../../index.html', import.meta.url), 'utf8').matchAll(
      /<script>([\s\S]*?)<\/script>/g
    )
  ].map((m) => m[1]!)
  const early = scripts.find((s) => s.includes('__opening = {}'))!

  function openPage(pathname: string, search: string) {
    const fetched: string[] = []
    const window: { __opening?: Record<string, unknown> } = {}
    runInNewContext(early, {
      window,
      location: { pathname, search },
      URLSearchParams,
      encodeURIComponent,
      JSON,
      Date,
      fetch: (url: string, init?: { body: string }) => {
        fetched.push(init ? `${url} ${init.body}` : url)
        return Promise.resolve({ ok: true, json: () => ({}) })
      }
    })
    return { fetched, keys: Object.keys(window.__opening ?? {}) }
  }

  it('route-analysis/analysis-load-order: opening Analyze on a flight or route starts its first lookups', () => {
    const flightPage = openPage('/analyze', '?q=dl286&day=2026-12-28')
    expect(flightPage.fetched).toEqual(['/api/flights/dated?q=DL286&date=2026-12-28'])
    expect(flightPage.keys).toEqual(['dated:DL286:2026-12-28'])
    const routePage = openPage('/analyze', '?from=jfk&to=mxp')
    expect(routePage.keys).toEqual(['airports:JFK', 'airports:MXP'])
    expect(routePage.fetched[0]).toContain('/api/airports/search')
    expect(openPage('/map', '?q=dl286').fetched).toEqual([])
  })
})
