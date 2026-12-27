/**
 * Keeps a saved flight's Flight Pack current whenever the phone has a connection, however briefly: fetch the newest
 * manifest, download the slabs the phone doesn't have yet (most useful first, a few at a time, each with a timeout),
 * and switch to the new pack only once all of its slabs are stored. An interrupted download resumes in the next
 * window, and slabs no saved flight needs any more are deleted.
 */
import type { FlyStore } from './db'
import { type SavedFlight, manifestUrl, referencedSlabs } from './flights'
import type { PackFrameInfo, PackManifest } from './pack'

/** The pack format this phone reads (backend FlightPack.version). */
export const packVersion = 2

export interface SyncProgress {
  done: number
  total: number
}

export interface SyncOptions {
  fetch?: typeof fetch
  now?: () => number
  manifestTimeoutMs?: number
  slabTimeoutMs?: number
  /** Slabs downloaded at once: plane Wi-Fi is slow per request more than per byte. */
  parallel?: number
  onProgress?: (p: SyncProgress) => void
}

export type SyncResult =
  /** The newest pack is in use: just downloaded, or already there. */
  | { status: 'updated' | 'current'; flight: SavedFlight }
  /** No usable connection (offline, a captive portal, a dead link); `flight` is unchanged or partly downloaded. */
  | { status: 'offline'; flight: SavedFlight; error: string }
  /**
   * Turbol has just restarted and is still loading turbulence data, so it has no whole pack to give yet. `flight` is
   * unchanged, keeping any pack it has; ask again after `retryAfterMs`.
   */
  | { status: 'loading'; flight: SavedFlight; retryAfterMs: number }

class Unreachable extends Error {}

class ServerLoading extends Error {
  retryAfterMs: number
  constructor(retryAfterMs: number) {
    super('Turbol is still loading turbulence data')
    this.retryAfterMs = retryAfterMs
  }
}

/**
 * Fetch and read the body within one deadline: a crawling plane link counts as no link, also when it stalls after the
 * headers. Statuses in `allow` come back like a 200.
 */
async function fetchWithin<T>(
  f: typeof fetch,
  url: string,
  timeoutMs: number,
  read: (res: Response) => Promise<T>,
  init: RequestInit = {},
  allow: number[] = []
): Promise<T> {
  const abort = new AbortController()
  const timer = setTimeout(() => abort.abort(), timeoutMs)
  try {
    const res = await f(url, { ...init, signal: abort.signal })
    if (!res.ok && !allow.includes(res.status)) throw new Unreachable(`${url}: HTTP ${res.status}`)
    return await read(res)
  } catch (e) {
    throw e instanceof Unreachable ? e : new Unreachable(`${url}: ${e}`)
  } finally {
    clearTimeout(timer)
  }
}

/** Whether a response really is Turbol's (a captive portal answers everything with its own page). */
function expectType(res: Response, type: string) {
  const got = res.headers.get('Content-Type') ?? ''
  if (!got.startsWith(type)) throw new Unreachable(`${res.url}: got ${got || 'no content type'}`)
}

/** /api/ping: true only when Turbol itself answered, quickly. */
export async function ping(f: typeof fetch = fetch, timeoutMs = 5000): Promise<boolean> {
  try {
    const read = async (res: Response) => {
      expectType(res, 'application/json')
      return res.json()
    }
    const body = await fetchWithin(f, '/api/ping', timeoutMs, read, { cache: 'no-store' })
    return body?.ok === 'turbol'
  } catch {
    return false
  }
}

export async function fetchManifest(
  flight: SavedFlight,
  f: typeof fetch = fetch,
  timeoutMs = 20000
): Promise<PackManifest> {
  const read = async (res: Response) => {
    expectType(res, 'application/json')
    // Turbol's own 503 is JSON; a captive portal's or the host's error page isn't.
    const body = res.status === 503 ? await res.json().catch(() => undefined) : await res.json()
    return { status: res.status, url: res.url, body }
  }
  const url = manifestUrl(flight)
  const res = await fetchWithin(f, url, timeoutMs, read, { cache: 'no-store' }, [503])
  if (res.status === 503) {
    // Turbol has just restarted and is still loading.
    if (res.body?.loading !== true) throw new Unreachable(`${res.url}: HTTP 503`)
    const after = Number(res.body.retryAfterSeconds)
    throw new ServerLoading(
      Number.isFinite(after) ? Math.min(300, Math.max(10, after)) * 1000 : 30_000
    )
  }
  const m = res.body as PackManifest
  if (m?.version !== packVersion || !Array.isArray(m.frames))
    throw new Error(`Unexpected pack version ${m?.version}: reload Turbol to update it`)
  return m
}

const sameFrames = (a?: PackManifest, b?: PackManifest) =>
  !!a &&
  !!b &&
  a.frames.length === b.frames.length &&
  a.frames.every((f, k) => f.url === b.frames[k].url)

/**
 * The order to download a pack's slabs in: the nowcast, then the GTG hours, then the global layer, each soonest
 * first, with hours that are already over last.
 */
export function downloadOrder(frames: PackFrameInfo[], now: number): PackFrameInfo[] {
  const rank = { nowcast: 0, forecast: 1, global: 2 }
  const over = (f: PackFrameInfo) => Date.parse(f.validTime) < now - 3 * 3600_000
  return [...frames].sort(
    (a, b) =>
      Number(over(a)) - Number(over(b)) ||
      rank[a.kind] - rank[b.kind] ||
      Date.parse(a.validTime) - Date.parse(b.validTime)
  )
}

/** Bytes a slab must have: levels x rows x columns, one byte each. */
const slabSize = (m: PackManifest, f: PackFrameInfo) =>
  m.levelsFt.length * (f.rowEnd - f.rowStart) * m.cols

export async function syncFlight(
  store: FlyStore,
  flight: SavedFlight,
  options: SyncOptions = {}
): Promise<SyncResult> {
  const f = options.fetch ?? fetch
  const now = options.now ?? Date.now
  let manifest: PackManifest
  try {
    manifest = await fetchManifest(flight, f, options.manifestTimeoutMs)
  } catch (e) {
    if (e instanceof Unreachable) return { status: 'offline', flight, error: e.message }
    if (e instanceof ServerLoading)
      return { status: 'loading', flight, retryAfterMs: e.retryAfterMs }
    throw e
  }
  // Listing the pack as pending before looking for its slabs keeps a clean-up running meanwhile from deleting any.
  const { working, missing } = await exclusively(async () => {
    const same = sameFrames(manifest, flight.manifest)
    const working = same ? flight : await savePack(store, flight, { pending: manifest })
    const missing: PackFrameInfo[] = []
    for (const fr of downloadOrder(manifest.frames, now()))
      if (!(await store.hasSlab(fr.url))) missing.push(fr)
    return { working, missing }
  })
  if (sameFrames(manifest, flight.manifest) && missing.length === 0) {
    const current = await usePack(store, flight, manifest, now())
    await cleanUp(store)
    return { status: 'current', flight: current }
  }
  const total = manifest.frames.length
  let done = total - missing.length
  options.onProgress?.({ done, total })

  let failure: Error | undefined
  const queue = [...missing]
  const worker = async () => {
    while (queue.length > 0 && !failure) {
      const fr = queue.shift()!
      try {
        const read = async (res: Response) => {
          expectType(res, 'application/octet-stream')
          return new Uint8Array(await res.arrayBuffer())
        }
        const bytes = await fetchWithin(f, fr.url, options.slabTimeoutMs ?? 60000, read)
        if (bytes.length !== slabSize(manifest, fr))
          throw new Unreachable(
            `${fr.url}: ${bytes.length} bytes, expected ${slabSize(manifest, fr)}`
          )
        await store.putSlab(fr.url, bytes)
        done += 1
        options.onProgress?.({ done, total })
      } catch (e) {
        failure ??= e instanceof Error ? e : new Error(String(e))
      }
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, options.parallel ?? 3) }, worker))
  if (failure) {
    if (failure instanceof Unreachable)
      return { status: 'offline', flight: working, error: failure.message }
    throw failure
  }

  const updated = await usePack(store, flight, manifest, now())
  await cleanUp(store)
  return { status: 'updated', flight: updated }
}

/** The fields of a saved flight that describe its pack: the download writes these and nothing else. */
export type PackFields = Partial<Pick<SavedFlight, 'manifest' | 'pending' | 'checkedAt'>>

/**
 * Writes pack fields over the stored flight, keeping what changed meanwhile (a takeoff tap or GPS fix during a slow
 * download). A flight removed meanwhile stays removed.
 */
async function savePack(
  store: FlyStore,
  flight: SavedFlight,
  fields: PackFields
): Promise<SavedFlight> {
  const stored = await store.updateFlight(flight.id, (f) => ({ ...f, ...fields }))
  return stored ?? { ...flight, ...fields }
}

/**
 * Switches a flight to a pack, but only while every one of its slabs is on the phone: a clean-up in another tab, whose
 * download replaced the pending pack, may have deleted some. The flight keeps what it has and the next try refetches.
 */
function usePack(
  store: FlyStore,
  flight: SavedFlight,
  manifest: PackManifest,
  checkedAt: number
): Promise<SavedFlight> {
  return exclusively(async () => {
    if ((await store.flights()).some((f) => f.id === flight.id))
      for (const fr of manifest.frames)
        if (!(await store.hasSlab(fr.url)))
          throw new Error('part of the download was cleared; Turbol fetches it again.')
    return savePack(store, flight, { manifest, pending: undefined, checkedAt })
  })
}

let queue: Promise<unknown> = Promise.resolve()

/**
 * Runs `body` while no other slab bookkeeping (listing, switching, clean-up) runs, in this tab or, where the browser has
 * Web Locks, another: each reads the flights and then changes what is stored, and must not interleave.
 */
function exclusively<T>(body: () => Promise<T>): Promise<T> {
  const locks = globalThis.navigator?.locks
  if (locks) return locks.request('turbol-slabs', body) as Promise<T>
  const run = queue.then(body)
  queue = run.catch(() => undefined)
  return run
}

/** Deletes the slabs no saved flight lists any more. */
export function cleanUp(store: FlyStore): Promise<void> {
  return exclusively(async () => {
    const keep = referencedSlabs(await store.flights())
    for (const url of await store.slabUrls()) if (!keep.has(url)) await store.deleteSlab(url)
  })
}

/** Forgets a flight and the slabs only it needed. */
export async function removeFlight(store: FlyStore, id: string): Promise<void> {
  await store.deleteFlight(id)
  await cleanUp(store)
}
