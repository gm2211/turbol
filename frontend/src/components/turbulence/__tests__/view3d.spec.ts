import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { WebMercatorViewport } from '@deck.gl/core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { type RoutePoint, loadRoute3d, saveRoute3d } from '@/api/flights'
import { flightLevel } from '@/api/turbulence'
import {
  columnTooltipHtml,
  isAllLevels,
  railMaxFt,
  railMinFt,
  visibleColumns
} from '@/components/turbulence/columns'
import {
  type Corridor,
  corridorCategory,
  corridorCells,
  corridorSegments,
  noChange,
  whatIfPath
} from '@/components/turbulence/corridor'
import { heightM } from '@/components/turbulence/scene3d'
import type { ColumnBatch, VolumeMessage } from '@/components/turbulence/volumeTypes'
import { fineForOneOffs } from '@/util/network'

const src = fileURLToPath(new URL('../../../', import.meta.url))

afterEach(() => vi.unstubAllGlobals())

/** One column per [level, category], as the volume worker fills the store. */
function batch(rows: [number, number][]): ColumnBatch {
  const of = (f: (r: [number, number]) => number) => Float32Array.from(rows.map(f))
  return {
    lat: of(() => 40),
    lon: of(() => -90),
    bottomFt: of(([ft]) => ft - 500),
    topFt: of(([ft]) => ft + 500),
    levelFt: of(([ft]) => ft),
    topLevelFt: of(([ft]) => ft),
    edr: of(() => 0.2),
    category: Uint8Array.from(rows.map((r) => r[1])),
    sizeKm: of(() => 18)
  }
}

describe('3D columns', () => {
  // The nowcast's levels: 100 ft, then every 1,000 ft up to FL500. Category 1 is Light, 2 Moderate.
  const levels = [100, ...Array.from({ length: 50 }, (_, k) => (k + 1) * 1000)]
  const store = batch(levels.map((ft, k) => [ft, k % 2 ? 1 : 2]))

  it('view-3d/all-levels: the rail at its full range shows every level there is, or all but the light ones', () => {
    const all: [number, number] = [railMinFt, railMaxFt]
    expect(isAllLevels(all)).toBe(true)
    expect(visibleColumns(store, levels.length, all, true).count).toBe(levels.length)
    const rough = visibleColumns(store, levels.length, all, false)
    expect(rough.count).toBe(levels.filter((_, k) => k % 2 === 0).length)
    // A narrower band still cuts.
    const band = visibleColumns(store, levels.length, [30000, 35000], true)
    expect(band.count).toBe(6)
    expect(Math.min(...band.bottom.subarray(0, band.count))).toBe(29500)
    expect(Math.max(...band.top.subarray(0, band.count))).toBe(35500)
    expect(isAllLevels([1000, 44000])).toBe(false)
  })

  it('view-3d/level-under-pointer: a stacked column names the level under the pointer and its EDR above its range and worst', () => {
    const html = columnTooltipHtml(33000, 35000, 'Light', 0.13, { levelFt: 34000, edr: 0.12 })
    const [first, second] = html.split('<br/>')
    expect(first).toBe(`<b>${flightLevel(34000)}</b> · Light (EDR 0.12)`)
    expect(second).toContain(`Light ${flightLevel(33000)}–${flightLevel(35000)}, worst EDR 0.13`)
  })

  it("view-3d/volume-voxels: a column's tooltip gives its level range and worst EDR", () => {
    expect(columnTooltipHtml(33000, 35000, 'Light', 0.13)).toBe(
      `<b>${flightLevel(33000)}–${flightLevel(35000)}</b> · Light (worst EDR 0.13)`
    )
  })
})

describe('3D heights', () => {
  it('view-3d/true-heights: one altitude is drawn equally high at every latitude, while widths keep the stretch', () => {
    const drawn = (lat: number) => {
      const viewport = new WebMercatorViewport({
        width: 800,
        height: 600,
        longitude: -90,
        latitude: lat,
        zoom: 5
      })
      const { unitsPerMeter } = viewport.distanceScales
      return {
        height: heightM(37000, lat, 30) * unitsPerMeter[2]!,
        width: 1000 * unitsPerMeter[0]!
      }
    }
    const equator = drawn(0)
    for (const lat of [25, 45, 60]) {
      expect(drawn(lat).height / equator.height).toBeCloseTo(1, 6)
      expect(drawn(lat).width).toBeGreaterThan(equator.width)
    }
  })
})

/** The files and packages reached from `entry` by static imports, which the browser loads up front. */
function staticImports(entry: string) {
  const files = new Set<string>()
  const packages = new Set<string>()
  const file = (path: string) =>
    ['', '.ts', '.vue', '/index.ts']
      .map((ext) => path + ext)
      .find((p) => existsSync(p) && statSync(p).isFile())
  const visit = (path: string) => {
    if (files.has(path)) return
    files.add(path)
    const code = readFileSync(path, 'utf8')
    const statement = /^\s*(?:import|export)\s+(?!type\b)(?:[^'"()=]*?\sfrom\s+)?['"]([^'"]+)['"]/gm
    for (const [, spec] of code.matchAll(statement)) {
      const bare = spec!.split('?')[0]!
      if (bare.startsWith('@/')) visit(file(join(src, bare.slice(2)))!)
      else if (bare.startsWith('.')) visit(file(resolve(dirname(path), bare))!)
      else packages.add(bare)
    }
  }
  visit(join(src, entry))
  return { files: [...files], packages: [...packages] }
}

describe('loading 3D', () => {
  it('view-3d/loads-on-demand: nothing the app loads up front reaches the 3D library', () => {
    const { files, packages } = staticImports('main.ts')
    expect(files.some((f) => f.endsWith('LiveMapView.vue'))).toBe(true)
    expect(files.filter((f) => /Map3D|scene3d/.test(f))).toEqual([])
    expect(packages.filter((p) => /^@(deck|luma)\.gl\//.test(p))).toEqual([])
    // The walk does find the library behind the 3D component.
    expect(staticImports('components/turbulence/Map3D.vue').packages).toContain('@deck.gl/core')
  })

  it('view-3d/loads-on-demand: ahead of time only on a connection fit for it', () => {
    for (const [connection, fine] of [
      [undefined, true],
      [{ effectiveType: '4g' }, true],
      [{ saveData: true }, false],
      [{ effectiveType: '2g' }, false],
      [{ effectiveType: 'slow-2g' }, false]
    ] as const) {
      vi.stubGlobal('navigator', { connection })
      expect(fineForOneOffs()).toBe(fine)
    }
  })

  it('view-3d/loads-without-freezing: the worker sends the columns nearest the camera first, in batches, with the total for progress', async () => {
    const posted: VolumeMessage[] = []
    const worker: {
      postMessage: (m: VolumeMessage) => void
      onmessage?: (e: { data: unknown }) => void
    } = { postMessage: (m) => posted.push(m) }
    vi.stubGlobal('self', worker)
    await import('@/components/turbulence/volumeWorker')

    // A TVB2 volume of 9,000 points in a row going east, one Moderate voxel each, and no global layer.
    const n = 9000
    const bytes = new ArrayBuffer(4 + 40 + 7 * n)
    const view = new DataView(bytes)
    let at = 0
    const int = (v: number) => (view.setInt32(at, v, true), (at += 4))
    const short = (v: number) => (view.setInt16(at, v, true), (at += 2))
    const byte = (v: number) => (view.setUint8(at, v), (at += 1))
    int(0x32425654)
    for (const [points, levels] of [
      [n, [35000]],
      [0, []]
    ] as const) {
      int(levels.length)
      levels.forEach(int)
      view.setFloat32(at, 18, true)
      at += 4
      int(points)
      int(points)
    }
    for (let p = 0; p < n; p++) short(p === 0 ? 4000 : 0)
    for (let p = 0; p < n; p++) short(p === 0 ? -12000 : 1)
    for (let p = 0; p < n; p++) byte(1)
    for (let p = 0; p < n; p++) byte(0)
    for (let p = 0; p < n; p++) byte(20)

    const thresholds = { light: 0.12, moderate: 0.14, severe: 0.44, extreme: 0.79 }
    worker.onmessage!({ data: { volume: bytes.slice(0, at), thresholds, center: [-20, 40] } })
    expect(posted.map((m) => m.type)).toEqual(['meta', 'batch', 'batch', 'done'])
    expect(posted[0]).toMatchObject({ total: n })
    const lons = posted.flatMap((m) => (m.type === 'batch' ? [...m.batch.lon] : []))
    expect(lons).toHaveLength(n)
    // The camera is east of the row's end: the eastern points first.
    expect(lons[0]).toBeCloseTo(-30.01, 2)
    expect(lons.every((lon, k) => k === 0 || lon <= lons[k - 1]!)).toBe(true)
  })
})

describe('flight in 3D', () => {
  const t = { light: 0.12, moderate: 0.14, severe: 0.44, extreme: 0.79 }
  const c: Corridor = {
    levelsFt: [-1000, 0, 1000],
    offsetsKm: [-15, 0, 15],
    points: 5,
    // Smooth, Light, Moderate by turns.
    edr: Uint8Array.from({ length: 5 * 9 }, (_, i) => [10, 26, 40][(i * 2 + (i % 5)) % 3]!)
  }
  const points = Array.from(
    { length: 5 },
    (_, k) =>
      ({
        lat: 50,
        lon: -30 + k * 4,
        distanceKm: k * 300,
        altitudeFt: 35000,
        minutesFromStart: k * 25,
        time: new Date(k * 1_500_000).toISOString()
      }) as RoutePoint
  )
  const category = (k: number, l: number, o: number) => corridorCategory(c, k, l, o, 1, t)

  it('view-3d/flight-corridor: the line takes the color of the cell it is in, so it matches the boxes around it', () => {
    for (const w of [noChange, { shiftFt: 1000, offsetKm: -15 }]) {
      const path = whatIfPath(c, points, w)
      const cells = corridorCells(c, points, path, category)
      // Only Light or worse is boxed, and the flight's own cell is marked at each point.
      expect(cells.every((cell) => cell.category >= 1)).toBe(true)
      for (const s of corridorSegments(path, category)) {
        const own = cells.find((cell) => cell.k === s.point && cell.onPath)
        if (s.block >= 1) expect(own?.category).toBe(s.block)
        else expect(own).toBeUndefined()
      }
    }
    const cells = corridorCells(c, points, whatIfPath(c, points, noChange), category)
    expect(cells.some((cell) => !cell.onPath)).toBe(true)
  })

  it('view-3d/flight-what-if: Explore in 3D carries the tried flight over', () => {
    const kept = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      setItem: (k: string, v: string) => kept.set(k, v),
      getItem: (k: string) => kept.get(k) ?? null
    })
    const whatIf = { shiftFt: 2000, offsetKm: 30 }
    saveRoute3d({ label: 'JFK → MXP', start: points[0]!.time, points, whatIf })
    expect(loadRoute3d()?.whatIf).toEqual(whatIf)
  })
})
