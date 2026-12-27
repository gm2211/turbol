/** Which of the 3D view's turbulence columns show for the flight-level rail's band, and what hovering one says. */
import { flightLevel } from '@/api/turbulence'
import { type ColumnBatch, columnCategories } from '@/components/turbulence/volumeTypes'

/** The flight-level rail's full range, in feet. */
export const railMinFt = 1000
export const railMaxFt = 45000

export const isAllLevels = ([lo, hi]: [number, number]) => lo <= railMinFt && hi >= railMaxFt

/**
 * The band to draw: the rail's full range means every level there is, including those past its ends (the nowcast
 * holds 100 ft and FL460 to FL500).
 */
export const shownBand = (band: [number, number]): [number, number] =>
  isAllLevels(band) ? [-Infinity, Infinity] : band

const lightIndex = columnCategories.indexOf('Light')

/** The columns inside the rail's band (cut to it), as indexes into the store plus their cut extents. */
export function visibleColumns(
  store: ColumnBatch,
  length: number,
  band: [number, number],
  showLight: boolean
) {
  const [lo, hi] = shownBand(band)
  const halfGap = 500
  const index = new Uint32Array(length)
  const bottom = new Float32Array(length)
  const top = new Float32Array(length)
  let count = 0
  for (let i = 0; i < length; i++) {
    if (store.topLevelFt[i]! < lo || store.levelFt[i]! > hi) continue
    if (!showLight && store.category[i] === lightIndex) continue
    index[count] = i
    bottom[count] = Math.max(store.bottomFt[i]!, lo - halfGap)
    top[count] = Math.min(store.topFt[i]!, hi + halfGap)
    count++
  }
  return { count, index, bottom, top }
}

/**
 * A column's tooltip. For a stacked one (`topLevel` above `bottomLevel`), the single level under the pointer and its
 * own EDR come first, above the column's range and worst EDR.
 */
export function columnTooltipHtml(
  bottomLevel: number,
  topLevel: number,
  category: string,
  worstEdr: number,
  hovered?: { levelFt: number; edr: number }
): string {
  if (topLevel === bottomLevel)
    return `<b>${flightLevel(bottomLevel)}</b> · ${category} (EDR ${worstEdr.toFixed(2)})`
  const range = `${flightLevel(bottomLevel)}–${flightLevel(topLevel)}`
  return hovered
    ? `<b>${flightLevel(hovered.levelFt)}</b> · ${category} (EDR ${hovered.edr.toFixed(2)})<br/>` +
        `<span style="opacity:.7">${category} ${range}, worst EDR ${worstEdr.toFixed(2)}</span>`
    : `<b>${range}</b> · ${category} (worst EDR ${worstEdr.toFixed(2)})`
}
