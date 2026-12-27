import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RoutePoint } from '@/api/flights'
import { fire, hasClass, mount, prepare, textOf } from '@/__tests__/mount'
import TimelineBar from '@/components/analysis/TimelineBar.vue'
import TurbulenceProfile from '@/components/analysis/TurbulenceProfile.vue'

const points = [0, 120, 240].map(
  (minutesFromStart, i) =>
    ({
      minutesFromStart,
      time: new Date(2026, 11, 28, 12 + 2 * i, 0).toISOString(),
      category: (['Smooth', 'Moderate', 'Smooth'] as const)[i]!,
      edr: [0.05, 0.213, 0.04][i],
      altitudeFt: 35000,
      nearGround: false
    }) as RoutePoint
)

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    }
  )
})
afterEach(() => vi.unstubAllGlobals())

// The mounted elements are 800 px wide; the chart keeps 8 px of padding either side.
const mouse = (clientX: number) => ({ clientX, pointerType: 'mouse' })

describe('reading the timeline', () => {
  it('route-analysis/timeline-readout: pointing at the category bar reads the minute under the cursor', async () => {
    const hover = vi.fn()
    const w = mount(prepare(TimelineBar), {
      segments: [{ category: 'Smooth', startMinute: 0, endMinute: 240 }],
      startLabel: 'Departure',
      endLabel: 'Arrival',
      onHover: hover
    })
    const bar = w.all(hasClass('bar'))[0]!
    await fire(bar, 'pointerdown', mouse(400))
    await fire(bar, 'pointermove', mouse(200))
    expect(hover.mock.calls).toEqual([[120], [60]])
    await fire(bar, 'pointerleave', mouse(0))
    expect(hover).toHaveBeenLastCalledWith(undefined)
    hover.mockClear()
    // A finger lifting off leaves the reading in place.
    await fire(bar, 'pointerleave', { pointerType: 'touch' })
    expect(hover).not.toHaveBeenCalled()
    w.setProps({ hoverMinute: 60 })
    await fire(bar, 'noop')
    expect(w.all(hasClass('cursor'))[0]!.style.left).toBe('25%')
    w.unmount()
  })

  it('route-analysis/timeline-readout: the EDR chart reads out time in, clock time, time left, category, EDR and level', async () => {
    const hover = vi.fn()
    const w = mount(prepare(TurbulenceProfile), {
      points,
      light: 0.12,
      moderate: 0.14,
      onHover: hover
    })
    const chart = w.all((n) => n.tag === 'svg')[0]!
    await fire(chart, 'pointermove', mouse(400))
    expect(hover).toHaveBeenLastCalledWith(120)
    w.setProps({ hoverMinute: 120 })
    await fire(chart, 'noop')
    const clock = new Date(points[1]!.time).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit'
    })
    expect(textOf(w.all(hasClass('readout'))[0]!)).toBe(
      `2h 00m in · ${clock} · 2h 00m left Moderate · EDR 0.213 · FL350`
    )
    await fire(chart, 'pointerleave', mouse(0))
    expect(hover).toHaveBeenLastCalledWith(undefined)
    w.unmount()
  })
})
