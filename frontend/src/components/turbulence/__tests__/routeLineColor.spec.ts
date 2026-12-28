/** The 3D route line takes the color of the blocks it visibly passes through, in both of the ways blocks are drawn. */
import { describe, expect, it } from 'vitest'
import type { RoutePoint } from '@/api/flights'
import {
  type Corridor,
  corridorCategory,
  corridorCells,
  corridorSegments,
  noChange,
  whatIfPath
} from '@/components/turbulence/corridor'
import { BlockIndex, routeSteps } from '@/components/turbulence/routeBlocks'
import type { ColumnBatch } from '@/components/turbulence/volumeTypes'

const t = { light: 0.12, moderate: 0.14, severe: 0.44, extreme: 0.79 }
const points = Array.from(
  { length: 9 },
  (_, k) =>
    ({ lat: 40, lon: -90 + k * 0.3, altitudeFt: 35000, distanceKm: k * 25 }) as RoutePoint
)

describe('3D route line color', () => {
  it('route-analysis/route-3d-line-matches-blocks: around the flight, each stretch is the color of the cell it is in', () => {
    const levelsFt = [-1000, 0, 1000]
    const offsetsKm = [-15, 0, 15]
    // The air changes along the route and between levels, so a wrong point or level would show.
    const edr = new Uint8Array(points.length * 9)
    points.forEach((_, k) =>
      levelsFt.forEach((_lev, l) =>
        offsetsKm.forEach((_o, o) => {
          edr[(k * 3 + l) * 3 + o] = [10, 26, 40, 100][(k + l) % 4]!
        })
      )
    )
    const corridor: Corridor = { levelsFt, offsetsKm, points: points.length, edr }
    const category = (k: number, l: number, o: number) => corridorCategory(corridor, k, l, o, 1, t)
    for (const change of [noChange, { shiftFt: 1000, offsetKm: 15 }]) {
      const path = whatIfPath(corridor, points, change)
      const onPath = new Map(
        corridorCells(corridor, points, path, category)
          .filter((c) => c.onPath)
          .map((c) => [c.k, c.category])
      )
      const segments = corridorSegments(path, category)
      expect(new Set(segments.map((s) => s.block)).size).toBeGreaterThan(2)
      // Smooth air has no box: the line there is the smooth color (0 or less).
      for (const s of segments) {
        const box = onPath.get(s.point)
        if (box === undefined) expect(s.block).toBeLessThan(1)
        else expect(s.block).toBe(box)
      }
    }
  })

  it('route-analysis/route-3d-line-matches-blocks: with the whole layer shown, each 3 km step is the color of the block it is in', () => {
    // One Moderate block over the middle of the route, at its altitude.
    const one = (v: number) => Float32Array.from([v])
    const store: ColumnBatch = {
      lat: one(40),
      lon: one(-88.8),
      bottomFt: one(34500),
      topFt: one(35500),
      levelFt: one(35000),
      topLevelFt: one(35000),
      edr: one(0.2),
      category: Uint8Array.from([2]),
      sizeKm: one(36)
    }
    const index = new BlockIndex(store, 1)
    const colored = routeSteps(points, 3).map((s) => {
      const lon = (s.from[0] + s.to[0]) / 2
      return { lon, block: index.categoryAt(40, lon, (s.from[2] + s.to[2]) / 2) }
    })
    const halfDeg = 18 / (111.32 * Math.cos((40 * Math.PI) / 180))
    for (const s of colored) expect(s.block).toBe(Math.abs(s.lon + 88.8) <= halfDeg ? 2 : -1)
    expect(colored.filter((s) => s.block === 2).length).toBeGreaterThan(8)
  })
})
