/** Opening Turbol: the service worker's app shell (src/sw.ts) and where the router takes a cold start. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { newFlight } from '@/fly/flights'

vi.mock('@/views/LiveMapView.vue', () => ({ default: {} }))
vi.mock('@/views/AnalyzeView.vue', () => ({ default: {} }))
vi.mock('@/fly/db', async (original) => {
  const db = await original<typeof import('@/fly/db')>()
  return { ...db, idbStore: db.memoryStore() }
})
vi.mock('vue-router', async (original) => {
  const router = await original<typeof import('vue-router')>()
  return { ...router, createWebHistory: router.createMemoryHistory }
})

const origin = 'https://turbol.test'

/** The browser's Cache Storage, by cache name and path. */
function cacheStorage() {
  const stores = new Map<string, Map<string, Response>>()
  const path = (r: string | { url: string }) =>
    new URL(typeof r === 'string' ? r : r.url, origin).pathname
  const open = async (name: string) => {
    const store = stores.get(name) ?? new Map<string, Response>()
    stores.set(name, store)
    return {
      put: async (k: string, v: Response) => void store.set(path(k), v),
      delete: async (k: string) => store.delete(path(k)),
      keys: async () => [...store.keys()].map((k) => ({ url: origin + k }))
    }
  }
  return {
    open,
    keys: async () => [...stores.keys()],
    delete: async (name: string) => stores.delete(name),
    match: async (r: string | { url: string }, o?: { cacheName?: string }) => {
      for (const [name, store] of stores)
        if (!o?.cacheName || o.cacheName === name) {
          const found = store.get(path(r))
          if (found) return found.clone()
        }
      return undefined
    }
  }
}

type Listener = (event: unknown) => void

/** Loads the service worker into a fake browser whose network is `state.network`. */
async function serviceWorker() {
  const listeners = new Map<string, Listener>()
  const state = {
    network: async (path: string): Promise<Response> =>
      new Response(`network ${path}`, { headers: { 'Content-Type': 'text/javascript' } })
  }
  const caches = cacheStorage()
  vi.stubGlobal('self', {
    location: new URL(origin),
    addEventListener: (type: string, l: Listener) => listeners.set(type, l),
    skipWaiting: async () => {},
    clients: { claim: async () => {} }
  })
  vi.stubGlobal('caches', caches)
  vi.stubGlobal('fetch', (r: string | { url: string }) =>
    state.network(typeof r === 'string' ? r : new URL(r.url).pathname)
  )
  vi.stubGlobal('__SHELL_VERSION__', 'v1')
  vi.stubGlobal('__SHELL_FILES__', ['/index.html', '/assets/app.js'])
  vi.stubGlobal('__SHELL_INDEX_HTML__', '<title>Turbol shell</title>')
  await import('@/sw')

  const install = async () => {
    let done: Promise<unknown> = Promise.resolve()
    listeners.get('install')!({ waitUntil: (p: Promise<unknown>) => (done = p) })
    await done
  }
  /** What the browser shows for a request, or undefined when the worker leaves it alone. */
  const get = async (path: string, mode = 'navigate') => {
    let answer: Promise<Response> | undefined
    listeners.get('fetch')!({
      request: { method: 'GET', url: origin + path, mode },
      respondWith: (p: Promise<Response>) => (answer = p)
    })
    return answer && (await answer).text()
  }
  return { state, install, get, caches }
}

beforeEach(() => vi.resetModules())
afterEach(() => vi.unstubAllGlobals())

const dead: Record<string, () => Promise<Response>> = {
  'airplane mode': async () => {
    throw new TypeError('Failed to fetch')
  },
  'a crawling link': () => new Promise<Response>(() => {}),
  "the host's error page": async () => new Response('Bad gateway', { status: 502 }),
  // A portal redirects; a worker sees that as an opaque response that isn't ok.
  'a captive portal': async () => new Response(null, { status: 302 })
}

describe('opening with no connection', () => {
  it('offline-flight/opens-with-no-connection: the app and its files open from the phone, whatever is wrong with the link', async () => {
    const sw = await serviceWorker()
    await sw.install()
    for (const [what, network] of Object.entries(dead)) {
      sw.state.network = network
      for (const path of ['/map', '/analyze?flight=x', '/'])
        expect(await sw.get(path), `${what} ${path}`).toContain('Turbol shell')
      expect(await sw.get('/assets/app.js', 'cors'), what).toBe('network /assets/app.js')
    }
    // The API is never answered from the shell.
    expect(await sw.get('/api/ping', 'cors')).toBeUndefined()
  }, 10_000)

  it('offline-flight/opens-with-no-connection: with a working connection, opening gets the latest deploy', async () => {
    const sw = await serviceWorker()
    await sw.install()
    sw.state.network = async () => new Response('<title>newer deploy</title>')
    expect(await sw.get('/map')).toContain('newer deploy')
  })

  it('offline-flight/updates-in-short-windows: while a flight is in the air the build on the phone stays, until after landing', async () => {
    const sw = await serviceWorker()
    await sw.install()
    const { setFlying } = await import('@/fly/flying')
    sw.state.network = async () => new Response('<title>newer deploy</title>')
    await setFlying(Date.now() + 3600_000)
    expect(await sw.get('/map')).toContain('Turbol shell')
    await expect(sw.install()).rejects.toThrow(/after landing/)
    await setFlying(Date.now() - 1000)
    expect(await sw.get('/map')).toContain('newer deploy')
    await expect(sw.install()).resolves.toBeUndefined()
  })
})

const jfk = { code: 'JFK', name: 'New York JFK', lat: 40.6413, lon: -73.7781 }
const bos = { code: 'BOS', name: 'Boston Logan', lat: 42.3656, lon: -71.0096 }

/** A cold start of the app at `/map`, with these flights on the phone. */
async function coldStart(onLine: boolean, departures: number[]) {
  vi.stubGlobal('navigator', { onLine })
  const { idbStore } = await import('@/fly/db')
  for (const f of await idbStore.flights()) await idbStore.deleteFlight(f.id)
  const ids: string[] = []
  for (const departure of departures) {
    const f = newFlight({
      label: 'B6 1',
      origin: jfk,
      destination: bos,
      departure,
      aircraftClass: 'Medium'
    })
    ids.push(f.id)
    await idbStore.putFlight(f)
  }
  const router = (await import('@/router')).default
  await router.push('/map')
  return { at: router.currentRoute.value.fullPath, ids }
}

describe('where a cold start goes', () => {
  it('offline-flight/opens-with-no-connection: offline, straight to the downloaded flight leaving next', async () => {
    const now = Date.now()
    const { at, ids } = await coldStart(false, [now + 9 * 3600_000, now + 3600_000])
    expect(at).toBe(`/analyze?flight=${ids[1]}`)
  })

  it('offline-flight/opens-with-no-connection: to the flight in the air even with a connection', async () => {
    const { at, ids } = await coldStart(true, [Date.now() - 30 * 60_000])
    expect(at).toBe(`/analyze?flight=${ids[0]}`)
  })

  it('offline-flight/opens-with-no-connection: the live map when online at the gate, or with nothing downloaded', async () => {
    expect((await coldStart(true, [Date.now() + 3600_000])).at).toBe('/map')
    vi.resetModules()
    expect((await coldStart(false, [])).at).toBe('/map')
  })
})

describe('the old 3D page', () => {
  it('view-3d/no-separate-page: there is no 3D page, and /3d opens the live map in 3D with that flight', async () => {
    vi.stubGlobal('navigator', { onLine: true })
    const router = (await import('@/router')).default
    await router.push('/3d?q=UA1517')
    expect(router.currentRoute.value.path).toBe('/map')
    expect(router.currentRoute.value.query).toEqual({ view: '3d', flights: 'UA1517' })
    const pages = router.getRoutes().filter((r) => r.components)
    expect(pages.map((r) => r.path).sort()).toEqual(['/analyze', '/map'])
  })
})
