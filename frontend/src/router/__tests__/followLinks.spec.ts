import { describe, expect, it, vi } from 'vitest'
import { navRoutes } from '@/components/layout/navRoutes'

vi.mock('vue-router', async (original) => {
  const actual = await original<typeof import('vue-router')>()
  return { ...actual, createWebHistory: actual.createMemoryHistory }
})
vi.mock('@/views/LiveMapView.vue', () => ({ default: {} }))
vi.mock('@/fly/downloads', () => ({
  downloads: { load: async () => undefined, flights: { value: [] } },
  inOrder: () => []
}))

const router = (await import('@/router')).default

describe('follow links', () => {
  it('follow-flight/follow-on-live-map: old /follow/<aircraft> links open the live map following it', async () => {
    await router.push('/follow/a1b2c3')
    expect(router.currentRoute.value.path).toBe('/map')
    expect(router.currentRoute.value.query).toEqual({ follow: 'a1b2c3' })
    await router.push('/follow')
    expect(router.currentRoute.value.fullPath).toBe('/map')
  })

  it('follow-flight/follow-on-live-map: the nav has no Follow tab', () => {
    expect(navRoutes.map((r) => r.path)).toEqual(['/map', '/analyze'])
    expect(navRoutes.some((r) => /follow/i.test(r.name + r.short))).toBe(false)
  })
})
