import { afterEach, describe, expect, it, vi } from 'vitest'

/** A screen whose media queries are evaluated for real: comma-separated alternatives of `(feature: value)` tests. */
function screen(width: number, pointer: 'fine' | 'coarse') {
  const state = { width, pointer }
  const listeners: ((e: { matches: boolean }) => void)[] = []
  const matches = (query: string) =>
    query.split(',').some((alternative) =>
      [...alternative.matchAll(/\(([a-z-]+):\s*([a-z0-9]+)\)/g)].every(([, feature, value]) => {
        if (feature === 'max-width') return state.width <= parseInt(value!)
        if (feature === 'pointer') return state.pointer === value
        throw new Error(`unknown media feature ${feature}`)
      })
    )
  const html = new Set<string>()
  vi.stubGlobal('window', {
    matchMedia: (query: string) => ({
      matches: matches(query),
      addEventListener: (_: string, fn: (e: { matches: boolean }) => void) =>
        listeners.push((e) => fn({ ...e, matches: matches(query) }))
    })
  })
  vi.stubGlobal('document', {
    createElement: () => ({}), // Vue asks for this as it loads
    documentElement: {
      classList: { toggle: (c: string, on: boolean) => (on ? html.add(c) : html.delete(c)) }
    }
  })
  return {
    html,
    resize(w: number) {
      state.width = w
      listeners.forEach((fn) => fn({ matches: false }))
    }
  }
}

async function load() {
  vi.resetModules()
  return (await import('../useMobile')).useMobile()
}

afterEach(() => vi.unstubAllGlobals())

describe('useMobile', () => {
  it('mobile/auto-detect: narrow screens, and touch screens up to 1024 px, get the mobile layout', async () => {
    const cases: [number, 'fine' | 'coarse', boolean][] = [
      [390, 'coarse', true],
      [760, 'fine', true],
      [761, 'fine', false],
      [1024, 'coarse', true],
      [1025, 'coarse', false],
      [1440, 'fine', false]
    ]
    for (const [width, pointer, mobile] of cases) {
      const s = screen(width, pointer)
      expect([width, pointer, (await load()).value]).toEqual([width, pointer, mobile])
      expect(s.html.has('mobile')).toBe(mobile)
    }
  })

  it('mobile/auto-detect: follows window resizes and rotation', async () => {
    const s = screen(1200, 'fine')
    const mobile = await load()
    s.resize(500)
    expect(mobile.value).toBe(true)
    expect(s.html.has('mobile')).toBe(true)
    s.resize(1200)
    expect(mobile.value).toBe(false)
    expect(s.html.has('mobile')).toBe(false)
  })
})
