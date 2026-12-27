import { describe, expect, it, vi } from 'vitest'
import LiveMapView from '@/views/LiveMapView.vue'
import router from '..'

vi.mock('vue-router', async (original) => {
  const actual = await original<typeof import('vue-router')>()
  return { ...actual, createWebHistory: actual.createMemoryHistory }
})
vi.mock('@/views/LiveMapView.vue', () => ({ default: { name: 'LiveMapView' } }))
vi.mock('@/fly/downloads', () => ({
  downloads: { load: () => Promise.resolve(), flights: { value: [] } },
  inOrder: () => []
}))

describe('router', () => {
  it('live-map/root-opens-map: the site root shows the live map', async () => {
    await router.push('/')
    expect(router.currentRoute.value.path).toBe('/map')
    expect(router.currentRoute.value.matched[0]!.components!.default).toBe(LiveMapView)
  })
})
