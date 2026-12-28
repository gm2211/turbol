/** The followed flight's strip: the real FollowStrip and followFlight, over a fake EventSource. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import type { LiveFlightUpdate } from '@/api/follow'
import { categoryColors } from '@/api/turbulence'
import { fire, hasClass, mount, prepare, settle, textOf } from '@/__tests__/mount'

const page = vi.hoisted(() => ({ active: undefined as unknown }))
vi.mock('@/util/usePageActive', async (original) => ({
  ...(await original<typeof import('@/util/usePageActive')>()),
  usePageActive: () => page.active
}))
vi.mock('@/fly/downloads', () => ({
  downloads: { flights: { value: [] }, states: {}, download: vi.fn() },
  packStatus: vi.fn()
}))

const { createPageActivity } = await import('@/util/usePageActive')
const FollowStrip = (await import('@/components/turbulence/FollowStrip.vue')).default

class Source {
  static all: Source[] = []
  closed = false
  onmessage?: (e: { data: string }) => void
  constructor(readonly url: string) {
    Source.all.push(this)
  }
  close() {
    this.closed = true
  }
  send(u: unknown) {
    this.onmessage!({ data: JSON.stringify(u) })
  }
}

const seg = (category: string, startMinute: number, endMinute: number) => ({
  category,
  startMinute,
  endMinute
})

const update: LiveFlightUpdate = {
  time: '2026-12-27T12:00:00Z',
  status: 'tracking',
  aircraftClass: 'Heavy',
  usingRoute: true,
  edrNow: 0.21,
  aircraft: {
    hex: 'abc123',
    callsign: 'DAL286',
    typeCode: 'B763',
    lat: 0,
    lon: -40,
    altitudeFt: 35000,
    onGround: false,
    groundSpeedKts: 470
  },
  route: {
    callsign: 'DAL286',
    iataCallsign: 'DL286',
    origin: { code: 'AAA', name: 'A', lat: 0, lon: -60 },
    destination: { code: 'BBB', name: 'B', lat: 0, lon: 0 }
  },
  upcoming: { headline: 'Moderate turbulence right now.', nowCategory: 'Moderate', worstNextHour: 'Severe' },
  ahead: {
    durationMinutes: 180,
    segments: [seg('Moderate', 0, 30), seg('Smooth', 30, 180)],
    points: [{ lat: 0, lon: -40 }]
  } as never
}

let mounted: ReturnType<typeof mount> | undefined
const active = ref(true)
function open(props: Record<string, unknown> = {}) {
  mounted = mount(prepare(FollowStrip), { hex: 'abc123', ...props })
  return mounted
}

beforeEach(() => {
  Source.all = []
  active.value = true
  page.active = active
  vi.useFakeTimers()
  vi.stubGlobal('window', globalThis)
  vi.stubGlobal('EventSource', Source)
})
afterEach(() => {
  mounted?.unmount()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const one = (name: string) => mounted!.all(hasClass(name))[0]!

describe('the follow strip', () => {
  it('follow-flight/follow-strip: freshness, progress, turbulence now, altitude and speed, the headline, the bar and the worst next hour', async () => {
    open()
    Source.all[0]!.send(update)
    await settle()
    expect(textOf(one('live'))).toBe('Live')
    await vi.advanceTimersByTimeAsync(7000)
    expect(textOf(one('live'))).toBe('Live · 7s ago')
    expect(textOf(one('callsign'))).toBe('DL286')
    // A third of the way from AAA to BBB.
    expect(one('progress').props['aria-label']).toBe('33% of the way')
    expect(textOf(one('ends'))).toBe('AAA 3h 00m left BBB')
    expect(textOf(one('now'))).toContain('Moderate')
    expect(textOf(one('stats'))).toBe('EDR 0.21 · FL350 · 470 kt')
    expect(textOf(one('headline'))).toBe('Moderate turbulence right now.')
    const bar = mounted!.all(hasClass('seg'))
    expect(bar.map((s) => [s.style.left, s.style.background])).toEqual([
      ['0%', categoryColors.Moderate],
      [`${100 / 6}%`, categoryColors.Smooth]
    ])
    expect(textOf(one('worst'))).toBe('Worst next hour: Severe')
    await vi.advanceTimersByTimeAsync(30_000)
    expect(textOf(one('live'))).toBe('Reconnecting…')
  })

  it('follow-flight/follow-strip: closing it asks to stop following, and ends the stream when removed', async () => {
    const close = vi.fn()
    const w = open({ onClose: close })
    const button = w.all((n) => n.props['aria-label'] === 'Stop following')[0]!
    await fire(button, 'click')
    expect(close).toHaveBeenCalledTimes(1)
    w.unmount()
    mounted = undefined
    expect(Source.all[0]!.closed).toBe(true)
  })

  it('follow-flight/follow-updates-every-ten-seconds: the stream closes while nobody is looking and reopens when they are', async () => {
    const seen: LiveFlightUpdate[] = []
    open({ onUpdate: (u: LiveFlightUpdate) => seen.push(u) })
    expect(Source.all.map((s) => s.url)).toEqual(['/api/live/flights/abc123/stream'])
    Source.all[0]!.send(update)
    // Later updates leave the path out; the map keeps the last one it was sent.
    Source.all[0]!.send({ ...update, ahead: { ...update.ahead, points: [] } })
    expect(seen[1]!.ahead!.points).toEqual([{ lat: 0, lon: -40 }])

    active.value = false
    await settle()
    expect(Source.all[0]!.closed).toBe(true)
    expect(Source.all).toHaveLength(1)
    active.value = true
    await settle()
    expect(Source.all).toHaveLength(2)
    expect(Source.all[1]!.closed).toBe(false)
    mounted!.setProps({ hex: 'def456' })
    await settle()
    expect(Source.all[1]!.closed).toBe(true)
    expect(Source.all[2]!.url).toBe('/api/live/flights/def456/stream')
  })

  it('follow-flight/follow-updates-every-ten-seconds: after 10 minutes without input the stream closes, and input reopens it', async () => {
    const inputs = new Map<string, () => void>()
    const on = (type: string, fn: () => void) => void inputs.set(type, fn)
    const activity = createPageActivity({
      document: { visibilityState: 'visible', addEventListener: on, removeEventListener: () => undefined },
      window: { addEventListener: on, removeEventListener: () => undefined },
      now: () => Date.now(),
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>)
    })
    page.active = activity.active
    open()
    await vi.advanceTimersByTimeAsync(9 * 60_000)
    expect(Source.all[0]!.closed).toBe(false)
    await vi.advanceTimersByTimeAsync(2 * 60_000)
    expect(Source.all[0]!.closed).toBe(true)
    inputs.get('pointerdown')!()
    await settle()
    expect(Source.all).toHaveLength(2)
    expect(Source.all[1]!.closed).toBe(false)
    activity.dispose()
  })
})
