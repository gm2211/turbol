import { createSSRApp, type Component } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { describe, expect, it, vi } from 'vitest'
import { categoryColors, type TurbulenceCategory } from '@/api/turbulence'
import TurbulenceLegend from '@/components/turbulence/TurbulenceLegend.vue'
import TimelineBar from '@/components/analysis/TimelineBar.vue'
import TurbulenceProfile from '@/components/analysis/TurbulenceProfile.vue'
import { ringColor } from '@/components/turbulence/planeIcon'

// planeIcon builds a Leaflet class when imported, which needs a browser; only its colour choice is used here.
vi.mock('leaflet', () => ({ default: { CircleMarker: { extend: () => class {} } } }))

const categories: TurbulenceCategory[] = ['Smooth', 'Light', 'Moderate', 'Severe', 'Extreme']

const render = (component: Component, props: Record<string, unknown>) =>
  renderToString(createSSRApp(component, props))

describe('categories/consistent-category-colours:', () => {
  it('gives each category a colour of its own', () => {
    expect(new Set(categories.map((c) => categoryColors[c])).size).toBe(categories.length)
  })

  it('draws the legend from it', async () => {
    const html = await render(TurbulenceLegend, { title: 'Turbulence' })
    const swatches = [...html.matchAll(/class="swatch" style="background:(#[0-9a-f]{6});/g)].map(
      (m) => m[1]
    )
    expect(swatches).toEqual(categories.map((c) => categoryColors[c]))
  })

  it('draws the profile bars from it', async () => {
    const points = categories.map((category, i) => ({
      category,
      minutesFromStart: i * 10,
      altitudeFt: 35000,
      edr: 0.1,
      nearGround: false
    }))
    const html = await render(TurbulenceProfile, { points, light: 0.12, moderate: 0.14 })
    const bars = [...html.matchAll(/<rect[^>]*? fill="(#[0-9a-f]{6})"/g)].map((m) => m[1])
    expect(bars).toEqual(categories.map((c) => categoryColors[c]))
  })

  it('draws the timeline from it', async () => {
    const segments = categories.map((category, i) => ({
      category,
      startMinute: i * 10,
      endMinute: i * 10 + 10
    }))
    const html = await render(TimelineBar, { segments, startLabel: 'a', endLabel: 'b' })
    const drawn = [...html.matchAll(/background:(#[0-9a-f]{6});/g)].map((m) => m[1])
    expect(drawn).toEqual(categories.map((c) => categoryColors[c]))
  })

  it('rings a plane with it, when there is anything to ring', () => {
    for (const c of ['Light', 'Moderate', 'Severe', 'Extreme'] as const)
      expect(ringColor(c)).toBe(categoryColors[c])
  })
})
