import { afterEach, describe, expect, it, vi } from 'vitest'
import { analyzeFlight } from '../analyzer'
import { type FlyStore, memoryStore } from '../db'
import { createDownloads, packStatus } from '../downloads'
import { type SavedFlight, loadPack, newFlight } from '../flights'
import { PackGrid } from '../geo'
import { type PackFrameInfo, type PackManifest, packSource } from '../pack'
import { estimate } from '../position'
import { packVersion, removeFlight, syncFlight } from '../sync'

const jfk = { code: 'JFK', name: 'New York JFK', lat: 40.6413, lon: -73.7781 }
const bos = { code: 'BOS', name: 'Boston Logan', lat: 42.3656, lon: -71.0096 }
const departure = Date.parse('2026-01-15T14:00:00Z')
const minute = 60_000
const levelsFt = [3000, 20000, 35000, 41000]
const grid = new PackGrid(jfk.lat, jfk.lon, bos.lat, bos.lon)
const slabBytes = levelsFt.length * grid.rows * grid.cols

const flight = (label = 'B6 1', at = departure): SavedFlight =>
  newFlight({ label, origin: jfk, destination: bos, departure: at, aircraftClass: 'Medium' })

const frame = (id: string): PackFrameInfo => ({
  id,
  kind: 'forecast',
  validTime: new Date(departure + 3600_000).toISOString(),
  issued: new Date(departure).toISOString(),
  rowStart: 0,
  rowEnd: grid.rows,
  url: `/api/packs/slab/${id}`
})

const manifest = (...ids: string[]): PackManifest => ({
  version: packVersion,
  origin: { lat: jfk.lat, lon: jfk.lon },
  destination: { lat: bos.lat, lon: bos.lon },
  departure: new Date(departure).toISOString(),
  totalKm: grid.totalKm,
  rows: grid.rows,
  cols: grid.cols,
  alongStepKm: grid.alongStepKm,
  crossStepKm: grid.crossStepKm,
  levelsFt,
  frames: ids.map(frame),
  forecastIssued: new Date(departure).toISOString(),
  thresholds: {
    Light: { light: 0.1, moderate: 0.11, severe: 0.36, extreme: 0.64 },
    Medium: { light: 0.12, moderate: 0.14, severe: 0.44, extreme: 0.79 },
    Heavy: { light: 0.14, moderate: 0.17, severe: 0.54, extreme: 0.96 }
  },
  generatedAt: new Date(departure).toISOString()
})

const json = (body: unknown) =>
  new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } })
const slab = () =>
  new Response(new Uint8Array(slabBytes).fill(20), {
    headers: { 'Content-Type': 'application/octet-stream' }
  })
/** A slab of EDR 0.2 everywhere, delta-coded: the first row of each level holds the value, the rows after it no change. */
const uniformSlab = () => {
  const bytes = new Uint8Array(slabBytes)
  for (let l = 0; l < levelsFt.length; l++)
    bytes.fill(40, l * grid.rows * grid.cols, l * grid.rows * grid.cols + grid.cols)
  return new Response(bytes, { headers: { 'Content-Type': 'application/octet-stream' } })
}

function server(state: { current: PackManifest; down?: boolean }, body = slab) {
  const asked: string[] = []
  const fetchFn = async (input: RequestInfo | URL): Promise<Response> => {
    const url = String(input)
    if (state.down) throw new TypeError('Failed to fetch')
    asked.push(url)
    if (url.startsWith('/api/ping')) return json({ ok: 'turbol' })
    if (url.startsWith('/api/packs/manifest')) return json(state.current)
    return body()
  }
  return { fetch: fetchFn as typeof fetch, asked }
}

/** A response whose headers arrive and whose body never does, until the request is aborted. */
const stalled = (type: string, signal: AbortSignal) =>
  new Response(
    new ReadableStream({
      start: (c) =>
        signal.addEventListener('abort', () =>
          c.error(new DOMException('The operation was aborted', 'AbortError'))
        )
    }),
    { headers: { 'Content-Type': type } }
  )

async function expectWhole(store: FlyStore) {
  for (const f of await store.flights())
    if (f.manifest) expect(await loadPack(store, f.manifest), f.label).toBeDefined()
}

afterEach(() => vi.unstubAllGlobals())

describe('offline flight', () => {
  it('offline-flight/usable-from-gate-until-airborne: a downloaded flight opens with no connection and is worked out on the phone, at the gate and in the air', async () => {
    const store = memoryStore()
    const state = { current: manifest('f1'), down: false }
    let now = departure - 60 * minute
    const online = createDownloads({
      store,
      fetch: server(state, uniformSlab).fetch,
      clock: () => now
    })
    const saved = await online.download(flight())
    await online.refresh()

    // On board: a new start of the app, with no network at all.
    state.down = true
    const offline = createDownloads({ store, fetch: server(state).fetch, clock: () => now })
    for (const at of [departure - 30 * minute, departure + 40 * minute]) {
      now = at
      await offline.refresh()
      await offline.wake()
      const [f] = offline.flights.value
      expect(f!.id).toBe(saved.id)
      expect(packStatus(f!, offline.states[f!.id])).toMatchObject({
        text: 'Ready offline',
        ready: true
      })
      expect(estimate(f!, now).phase).toBe(at < departure ? 'gate' : 'air')
      const pack = (await loadPack(store, f!.manifest!))!
      const a = analyzeFlight(
        packSource(pack),
        jfk.lat,
        jfk.lon,
        bos.lat,
        bos.lon,
        estimate(f!, now).planStart,
        undefined,
        'Medium',
        { now }
      )
      expect(a.summary.worstCategory).toBe('Moderate')
      expect(a.summary.verdict.length).toBeGreaterThan(0)
      expect(a.segments.length).toBeGreaterThan(0)
      expect(a.points.length).toBeGreaterThan(10)
    }

    // And it can be removed, pack and all.
    await offline.remove(saved.id)
    expect(await store.flights()).toEqual([])
    expect(await store.slabUrls()).toEqual([])
  })

  it('offline-flight/updates-in-short-windows: a link that stalls after the headers counts as no link, for the manifest and for a slab', async () => {
    const store = memoryStore()
    await store.putFlight(flight())
    const hangingManifest: typeof fetch = async (_, init) =>
      stalled('application/json', init!.signal!)
    const first = await syncFlight(store, flight(), {
      fetch: hangingManifest,
      manifestTimeoutMs: 20
    })
    expect(first.status).toBe('offline')

    const hangingSlab: typeof fetch = async (input, init) =>
      String(input).includes('/manifest')
        ? json(manifest('f1'))
        : stalled('application/octet-stream', init!.signal!)
    const second = await syncFlight(store, flight(), { fetch: hangingSlab, slabTimeoutMs: 20 })
    expect(second.status).toBe('offline')
    expect(second.flight.manifest).toBeUndefined()
  }, 2000)

  it('offline-flight/updates-in-short-windows: removing another flight during a download never leaves the pack in use short of a slab', async () => {
    const store = memoryStore()
    const a = flight('A')
    const b = flight('B', departure + 24 * 60 * minute)
    await store.putFlight(a)
    await store.putFlight(b)
    await syncFlight(store, b, { fetch: server({ current: manifest('shared') }).fetch })

    // B's clean-up reads the flights, then is slow to list the slabs; A's download runs meanwhile.
    let release = () => {}
    const gate = new Promise<void>((done) => (release = done))
    let held = false
    const slow: FlyStore = {
      ...store,
      slabUrls: async () => {
        if (!held) {
          held = true
          await gate
        }
        return store.slabUrls()
      }
    }
    const removing = removeFlight(slow, b.id)
    await new Promise((done) => setTimeout(done, 5))
    const syncing = syncFlight(slow, a, {
      fetch: server({ current: manifest('shared', 'new') }).fetch
    })
    await new Promise((done) => setTimeout(done, 20))
    release()
    await removing
    expect((await syncing).status).toBe('updated')
    await expectWhole(store)
  })

  it('offline-flight/updates-in-short-windows: a slab cleared under a download keeps the older pack, and the next window fetches it again', async () => {
    const store = memoryStore()
    await store.putFlight(flight())
    const first = await syncFlight(store, flight(), {
      fetch: server({ current: manifest('old') }).fetch
    })
    const s = server({ current: manifest('one', 'two') })
    // As another tab's clean-up would, after its own download replaced the pending pack.
    const clearing: typeof fetch = async (input, init) => {
      if (String(input).endsWith('/two')) await store.deleteSlab('/api/packs/slab/one')
      return s.fetch(input, init)
    }
    await expect(
      syncFlight(store, first.flight, { fetch: clearing, parallel: 1 })
    ).rejects.toThrow(/cleared/)
    const [kept] = await store.flights()
    expect(kept!.manifest!.frames.map((f) => f.id)).toEqual(['old'])
    await expectWhole(store)

    const again = await syncFlight(store, kept!, { fetch: s.fetch })
    expect(again.status).toBe('updated')
    await expectWhole(store)

    // A pack in use that lost a slab is completed rather than left as current.
    await store.deleteSlab('/api/packs/slab/two')
    s.asked.length = 0
    expect((await syncFlight(store, again.flight, { fetch: s.fetch })).status).toBe('updated')
    expect(s.asked).toContain('/api/packs/slab/two')
    await expectWhole(store)
  })

  it('offline-flight/updates-in-short-windows: checks again as soon as the connection is back or Turbol comes to the front', async () => {
    const window = Object.assign(new EventTarget(), { setInterval: () => 0 })
    const document = Object.assign(new EventTarget(), { visibilityState: 'visible' })
    vi.stubGlobal('window', window)
    vi.stubGlobal('document', document)
    const store = memoryStore()
    await store.putFlight(flight())
    let now = departure - 5 * 60 * minute
    const s = server({ current: manifest('f1') })
    const d = createDownloads({ store, fetch: s.fetch, clock: () => now })
    const manifests = () => s.asked.filter((u) => u.includes('/manifest')).length
    d.start()
    await d.refresh()
    expect(manifests()).toBe(1)

    now += 2 * minute
    await d.refresh()
    expect(manifests()).toBe(1) // at the gate the timer waits 10 minutes
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.waitFor(() => expect(manifests()).toBe(2))
    await d.refresh()
    window.dispatchEvent(new Event('online'))
    await vi.waitFor(() => expect(manifests()).toBe(3))
  })
})
