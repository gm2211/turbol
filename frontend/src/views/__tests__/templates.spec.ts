/** Templates rendered to HTML (server rendering), with Vuetify's components as stand-ins that record their props. */
import { describe, expect, it, vi } from 'vitest'
import { createSSRApp, h, ref, type Component } from 'vue'
import { renderToString } from 'vue/server-renderer'

// The templates import Vuetify's components one by one: each becomes a tag that records its attributes.
const vuetify = vi.hoisted(() => ({
  seen: [] as { name: string; attrs: Record<string, unknown> }[],
  module: async (...names: string[]) => {
    const { defineComponent, h } = await import('vue')
    return Object.fromEntries(
      names.map((name) => [
        name,
        defineComponent({
          inheritAttrs: false,
          setup(_, { attrs, slots }) {
            vuetify.seen.push({ name, attrs: { ...attrs } })
            return () => h(`x-${name}`, slots.default?.())
          }
        })
      ])
    )
  }
}))
vi.mock('vuetify/components/VApp', () => vuetify.module('VApp'))
vi.mock('vuetify/components/VAppBar', () => vuetify.module('VAppBar'))
vi.mock('vuetify/components/VAvatar', () => vuetify.module('VAvatar'))
vi.mock('vuetify/components/VBottomNavigation', () => vuetify.module('VBottomNavigation'))
vi.mock('vuetify/components/VBtn', () => vuetify.module('VBtn'))
vi.mock('vuetify/components/VCard', () => vuetify.module('VCard'))
vi.mock('vuetify/components/VGrid', () => vuetify.module('VContainer'))
vi.mock('vuetify/components/VIcon', () => vuetify.module('VIcon'))
vi.mock('vuetify/components/VImg', () => vuetify.module('VImg'))
vi.mock('vuetify/components/VMain', () => vuetify.module('VMain'))
vi.mock('vuetify/components/VRangeSlider', () => vuetify.module('VRangeSlider'))
vi.mock('vuetify/components/VSlider', () => vuetify.module('VSlider'))

const mobile = vi.hoisted(() => ({ value: false }))
vi.mock('@/util/useMobile', () => ({ useMobile: () => ref(mobile.value) }))
vi.mock('vue-router', () => ({
  useRoute: () => ({ path: '/map', query: {} }),
  RouterView: { render: () => null }
}))
type Attrs = Record<string, unknown>

/** Renders `component` to HTML; `seen` lists the Vuetify components and router links it used. */
async function render(component: Component, props: Attrs = {}) {
  vuetify.seen.length = 0
  const app = createSSRApp({ render: () => h(component, props) })
  app.component('router-link', (await vuetify.module('router-link'))['router-link']!)
  app.component('router-view', { render: () => null })
  app.config.globalProperties.$route = { path: '/map' } as never
  const html = await renderToString(app, {})
  return { html, seen: [...vuetify.seen] }
}

describe('turbulence legend', () => {
  it('live-map/neutral-planes-with-turbulence-ring: explains the ring around a plane', async () => {
    const legend = (await import('@/components/turbulence/TurbulenceLegend.vue')).default
    const { html } = await render(legend, { title: 'Turbulence at FL350', aircraftKey: true })
    expect(html).toContain('Ring around a plane: turbulence at its own altitude')
    const without = await render(legend, { title: 'Turbulence at FL350' })
    expect(without.html).not.toContain('Ring around a plane')
  })

  it('live-map/coarse-layer-visible: explains the dashed line', async () => {
    const legend = (await import('@/components/turbulence/TurbulenceLegend.vue')).default
    const { html } = await render(legend, { title: 't', coarseKm: 27.8 })
    expect(html).toContain('US: GTG 3 km · outside: WAFS/GFS ~28 km')
    expect(html).toContain('class="dashed"')
  })
})

describe('altitude rail', () => {
  it('live-map/altitude-rail: one level in 2D, a band of levels in 3D, applied when let go', async () => {
    const rail = (await import('@/components/turbulence/AltitudeRail.vue')).default
    const levels: unknown[] = []
    const bands: unknown[] = []
    const listeners = {
      'onUpdate:level': (l: unknown) => levels.push(l),
      'onUpdate:band': (b: unknown) => bands.push(b)
    }
    const flat = await render(rail, {
      range: false,
      level: 35000,
      band: [31000, 39000],
      ...listeners
    })
    expect(flat.html).toContain('FL350')
    const slider = flat.seen.find((s) => s.name === 'VSlider')!.attrs
    ;(slider['onUpdate:modelValue'] as (v: number) => void)(24000)
    expect(levels).toEqual([])
    ;(slider.onEnd as () => void)()
    expect(levels).toEqual([24000])

    const tilted = await render(rail, {
      range: true,
      level: 35000,
      band: [31000, 39000],
      ...listeners
    })
    expect(tilted.html).toContain('FL310–FL390')
    const range = tilted.seen.find((s) => s.name === 'VRangeSlider')!.attrs
    ;(range['onUpdate:modelValue'] as (v: number[]) => void)([20000, 30000])
    ;(range.onEnd as () => void)()
    expect(bands).toEqual([[20000, 30000]])
  })
})

describe('app layout', () => {
  async function layout(isMobile: boolean) {
    mobile.value = isMobile
    const app = (await import('@/App.vue')).default
    return render(app)
  }
  const linksIn = (seen: { name: string; attrs: Attrs }[], name: string) =>
    seen.filter((s) => s.name === name && s.attrs.to).map((s) => s.attrs.to)

  it('mobile/bottom-tab-bar: replaces the header tabs with a bottom tab bar and shortens the app bar', async () => {
    const desktop = await layout(false)
    expect(linksIn(desktop.seen, 'router-link')).toEqual(['/map', '/analyze'])
    expect(desktop.seen.some((s) => s.name === 'VBottomNavigation')).toBe(false)
    expect(desktop.seen.find((s) => s.name === 'VAppBar')!.attrs.density).toBe('default')

    const phone = await layout(true)
    expect(linksIn(phone.seen, 'router-link')).toEqual([])
    expect(phone.seen.some((s) => s.name === 'VBottomNavigation')).toBe(true)
    expect(linksIn(phone.seen, 'VBtn')).toEqual(['/map', '/analyze'])
    expect(phone.seen.find((s) => s.name === 'VAppBar')!.attrs.density).toBe('compact')
  })
})
