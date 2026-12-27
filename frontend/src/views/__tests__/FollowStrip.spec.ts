import { afterEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { fakeBrowser, mountScript } from './harness'

const streams = vi.hoisted(() => ({ opened: [] as string[], closed: [] as string[] }))
vi.mock('@/api/follow', () => ({
  followFlight: (hex: string) => {
    streams.opened.push(hex)
    return () => streams.closed.push(hex)
  }
}))
vi.mock('@/fly/downloads', () => ({
  downloads: { flights: { value: [] }, states: {} },
  packStatus: () => ({})
}))
vi.mock('@/fly/live', () => ({ flightFromLive: () => undefined, sameFlight: () => false }))
vi.mock('vuetify/components/VBtn', () => ({ VBtn: {} }))
vi.mock('vuetify/components/VIcon', () => ({ VIcon: {} }))

afterEach(() => vi.unstubAllGlobals())

describe('followed flight strip', () => {
  it('live-map/pause-when-hidden-or-idle: closes the followed-flight stream while hidden, reopens after', async () => {
    const browser = fakeBrowser()
    vi.resetModules()
    const strip = await import('@/components/turbulence/FollowStrip.vue')
    const mounted = await mountScript(strip.default, { hex: 'abc' })
    expect(streams.opened).toEqual(['abc'])

    browser.hide(true)
    await nextTick()
    expect(streams.closed).toEqual(['abc'])
    expect(streams.opened).toEqual(['abc'])

    browser.hide(false)
    await nextTick()
    expect(streams.opened).toEqual(['abc', 'abc'])
    mounted.unmount()
    expect(streams.closed).toEqual(['abc', 'abc'])
  })
})
