/** The analysis map: the real RouteMap over a Leaflet that only records what it is asked. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RoutePoint } from '@/api/flights'
import { type TurbulenceCategory, categoryColors } from '@/api/turbulence'
import { mount, prepare, settle } from '@/__tests__/mount'

const leaflet = vi.hoisted(() => {
  const made: any[] = []
  const legends: string[] = []
  function layer(kind: string, args: any[] = []): any {
    const calls: Record<string, any[][]> = {}
    const proxy: any = new Proxy({ kind, args, calls } as any, {
      get(t, key: string) {
        if (key in t) return t[key]
        if (key === 'then') return undefined
        return (...a: any[]) => {
          ;(calls[key] ??= []).push(a)
          return proxy
        }
      }
    })
    made.push(proxy)
    return proxy
  }
  class Control {
    onAdd: () => { innerHTML: string } = () => ({ innerHTML: '' })
    addTo() {
      legends.push(this.onAdd().innerHTML)
      return this
    }
    remove() {}
  }
  return {
    made,
    legends,
    map: () => layer('map'),
    layerGroup: () => layer('group'),
    tileLayer: (...a: any[]) => layer('tile', a),
    polyline: (...a: any[]) => layer('polyline', a),
    marker: (...a: any[]) => layer('marker', a),
    circleMarker: (...a: any[]) => layer('circle', a),
    latLngBounds: () => layer('bounds'),
    divIcon: (options: any) => ({ options }),
    Control,
    DomUtil: { create: () => ({ innerHTML: '' }) },
    CircleMarker: { extend: () => class {} }
  }
})
vi.mock('leaflet', () => ({ default: leaflet }))

const RouteMap = (await import('@/components/analysis/RouteMap.vue')).default

const point = (lat: number, lon: number, category: TurbulenceCategory, minute: number) =>
  ({ lat, lon, category, minutesFromStart: minute }) as RoutePoint
const points = [
  point(40, -74, 'Smooth', 0),
  point(44, -50, 'Moderate', 120),
  point(45, 8, 'Smooth', 480)
]
const jfk = { code: 'JFK', name: 'JFK', lat: 40, lon: -74 }
const mxp = { code: 'MXP', name: 'MXP', lat: 45, lon: 8 }

let mounted: ReturnType<typeof mount> | undefined
function open(extra: Record<string, unknown> = {}) {
  leaflet.made.length = 0
  leaflet.legends.length = 0
  mounted = mount(prepare(RouteMap), {
    points,
    origin: jfk,
    destination: mxp,
    legend: true,
    ...extra
  })
  return mounted
}
afterEach(() => mounted?.unmount())
const of = (kind: string) => leaflet.made.filter((l) => l.kind === kind)

describe('route map', () => {
  it('route-analysis/route-map-legend: explains the ribbon colours, the line, the red ring and the live aircraft', async () => {
    open({
      pathLabel: "DAL184's last track, flown Dec 26 (UTC)",
      worst: [44, -50],
      worstLabel: 'Worst forecast bump: Moderate at 2h 00m',
      aircraft: { hex: 'abc', callsign: 'DAL184', lat: 44, lon: -50, altitudeFt: 35000, category: 'Smooth' }
    })
    await settle()
    const legend = leaflet.legends.at(-1)!
    expect(legend).toContain(`background:${categoryColors.Smooth}`)
    expect(legend).toContain(`background:${categoryColors.Moderate}`)
    expect(legend).toContain("DAL184's last track, flown Dec 26 (UTC)")
    expect(legend).toContain('border-color:#dc2626')
    expect(legend).toContain('Worst forecast bump: Moderate at 2h 00m')
    expect(legend).toContain('DAL184 now, FL350')
    const ring = of('circle').find((c) => c.args[1].color === '#dc2626')!
    expect(ring.args[0]).toEqual([44, -50])
  })

  it('route-analysis/route-map-legend: without a track the line is called a great circle, with no ring or aircraft', async () => {
    open()
    await settle()
    const legend = leaflet.legends.at(-1)!
    expect(legend).toContain('Great-circle route')
    expect(legend).not.toContain('Worst')
    expect(legend).not.toContain('now, FL')
  })

  it('route-analysis/route-map-legend: airport labels sit on the side away from the route', async () => {
    open()
    await settle()
    const directions = of('circle')
      .filter((c) => c.calls.bindTooltip && c.calls.bindTooltip[0][1].permanent)
      .map((c) => [c.calls.bindTooltip[0][0], c.calls.bindTooltip[0][1].direction])
    // JFK lies south of MXP, so its label goes below, and MXP's above.
    expect(directions).toEqual([
      ['JFK', 'bottom'],
      ['MXP', 'top']
    ])
  })

  it('route-analysis/timeline-readout: the point being read is marked on the map, and cleared', async () => {
    const w = open()
    await settle()
    w.setProps({ cursor: points[1] })
    await settle()
    const marker = of('circle').find((c) => c.args[1].radius === 7)!
    expect(marker.args[0]).toEqual([44, -50])
    expect(marker.calls.bindTooltip[0][0]).toBe('2h 00m · Moderate')
    w.setProps({ cursor: undefined })
    await settle()
    expect(marker.calls.remove).toHaveLength(1)
  })
})
