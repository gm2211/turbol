import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import type { TurbulenceColumn } from '@/api/turbulence'
import { fakeBrowser, mountScript } from './harness'
import { fakeLeaflet } from './fakeLeaflet'

const fetchColumn = vi.hoisted(() => vi.fn())
vi.mock('@/api/turbulence', async (original) => ({ ...(await original<object>()), fetchColumn }))

interface Tip {
  x: number
  loading: boolean
  edr?: number
  category: string
  coarse?: boolean
}

/** A column whose EDR says which cell it is: latitude / 100 at FL350, double that at FL300. */
const column = (lat: number, source = 'Nowcast'): TurbulenceColumn => ({
  frameId: 'f',
  lat,
  lon: 0,
  source: source as TurbulenceColumn['source'],
  levels: [
    { levelFt: 35000, edr: lat / 100, category: 'Light' },
    { levelFt: 30000, edr: lat / 50, category: 'Moderate' }
  ]
})

const at = (lat: number, x = 1, pointerType = 'mouse') => ({
  latlng: { lat, lng: 0 },
  containerPoint: { x, y: 2 },
  originalEvent: { pointerType }
})

beforeEach(() => {
  vi.useFakeTimers()
  fetchColumn.mockReset()
  fetchColumn.mockImplementation(async (_: string, lat: number) => column(lat))
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

async function mount() {
  fakeBrowser()
  const map = fakeLeaflet().L.map()
  const view = await import('@/components/turbulence/EdrHover.vue')
  const mounted = await mountScript<{ tip?: Tip }>(view.default, {
    map,
    frameId: 'f',
    levelFt: 35000,
    levelLabel: 'FL350'
  })
  return { ...mounted, map }
}

describe('EDR readout', () => {
  it('live-map/edr-on-hover: shows the value, category and level of the cell under the pointer', async () => {
    const { state, map, props } = await mount()
    map.fire('mousemove', at(40))
    expect(state.tip).toMatchObject({ loading: true, edr: undefined })
    await vi.advanceTimersByTimeAsync(100)
    expect(state.tip).toMatchObject({ loading: false, edr: 0.4, category: 'Light' })
    expect(fetchColumn).toHaveBeenCalledWith('f', 40, 0)

    // Another level comes from the same column, without asking again.
    props.levelFt = 30000
    await nextTick()
    await vi.advanceTimersByTimeAsync(100)
    expect(state.tip).toMatchObject({ loading: false, edr: 0.8, category: 'Moderate' })
    expect(fetchColumn).toHaveBeenCalledTimes(1)
  })

  it('live-map/edr-on-hover: while a cell loads it never shows a reading from another cell', async () => {
    const replies: ((c: TurbulenceColumn) => void)[] = []
    fetchColumn.mockImplementation(() => new Promise((r) => replies.push(r)))
    const { state, map } = await mount()
    map.fire('mousemove', at(40))
    await vi.advanceTimersByTimeAsync(100)
    map.fire('mousemove', at(50, 9))
    expect(state.tip).toMatchObject({ loading: true, edr: undefined, x: 9 })
    await vi.advanceTimersByTimeAsync(100)
    replies[0]!(column(40)) // the first cell's answer arrives late
    await vi.advanceTimersByTimeAsync(0)
    expect(state.tip).toMatchObject({ loading: true, edr: undefined })
    replies[1]!(column(50))
    await vi.advanceTimersByTimeAsync(0)
    expect(state.tip).toMatchObject({ loading: false, edr: 0.5 })
  })

  it('live-map/edr-on-hover: a tap on a touch screen shows it at the tap point', async () => {
    const { state, map } = await mount()
    map.fire('click', at(40, 7, 'mouse'))
    expect(state.tip).toBeUndefined()
    map.fire('click', at(40, 7, 'touch'))
    await vi.advanceTimersByTimeAsync(10)
    expect(state.tip).toMatchObject({ x: 7, edr: 0.4 })
  })

  it('live-map/coarse-layer-visible: the readout marks values from the global layer outside GTG', async () => {
    fetchColumn.mockImplementation(async (_: string, lat: number) => column(lat, 'Global'))
    const { state, map } = await mount()
    map.fire('mousemove', at(40))
    await vi.advanceTimersByTimeAsync(100)
    expect(state.tip).toMatchObject({ coarse: true })
  })
})
