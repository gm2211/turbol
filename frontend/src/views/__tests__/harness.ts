/**
 * Runs a real component's `<script setup>` with no DOM: a browser stand-in (window, document, timers), a fake Leaflet
 * and a renderer that only creates the elements the script holds refs to. Tests then drive the component's own state
 * and event listeners; the template itself is not rendered.
 */
import { type Component, createRenderer, h, nextTick, reactive, type VNode } from 'vue'
import { vi } from 'vitest'

type Listener = (event: unknown) => void

export function eventTarget() {
  const listeners = new Map<string, Set<Listener>>()
  return {
    addEventListener(type: string, fn: Listener) {
      if (!listeners.has(type)) listeners.set(type, new Set())
      listeners.get(type)!.add(fn)
    },
    removeEventListener(type: string, fn: Listener) {
      listeners.get(type)?.delete(fn)
    },
    emit(type: string, event: unknown = {}) {
      for (const fn of [...(listeners.get(type) ?? [])]) fn(event)
    }
  }
}

/** Installs window, document and friends. Call before importing anything that reads them at module load. */
export function fakeBrowser() {
  const images: { src: string; onload?: () => void }[] = []
  const win = Object.assign(eventTarget(), {
    setTimeout: (fn: () => void, ms?: number) => setTimeout(fn, ms),
    clearTimeout: (id: number) => clearTimeout(id),
    setInterval: (fn: () => void, ms?: number) => setInterval(fn, ms),
    clearInterval: (id: number) => clearInterval(id),
    matchMedia: () => ({ matches: false, addEventListener: () => undefined }),
    location: { href: 'http://localhost/map', search: '', pathname: '/map' }
  })
  const doc = Object.assign(eventTarget(), {
    visibilityState: 'visible',
    documentElement: { classList: { toggle: () => undefined } },
    getElementById: () => null
  })
  const connection = { saveData: true, effectiveType: '4g', downlink: 10, ...eventTarget() }
  vi.stubGlobal('window', win)
  vi.stubGlobal('requestAnimationFrame', (fn: (t: number) => void) =>
    setTimeout(() => fn(performance.now()), 16)
  )
  vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id))
  vi.stubGlobal('document', doc)
  vi.stubGlobal('navigator', { connection, onLine: true })
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    }
  )
  vi.stubGlobal(
    'Image',
    class {
      onload?: () => void
      onerror?: () => void
      set src(url: string) {
        images.push({ src: url, onload: this.onload })
      }
    }
  )
  return {
    window: win,
    document: doc,
    connection,
    images,
    /** Hides or shows the tab, as the browser would. */
    hide(hidden: boolean) {
      doc.visibilityState = hidden ? 'hidden' : 'visible'
      doc.emit('visibilitychange')
    }
  }
}

export function fakeElement(tag = 'div') {
  return Object.assign(eventTarget(), {
    tag,
    style: {} as Record<string, string>,
    children: [] as unknown[],
    appendChild(child: unknown) {
      this.children.push(child)
    },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1000, height: 800 })
  })
}

type El = ReturnType<typeof fakeElement>

const renderer = createRenderer<El | object, El>({
  createElement: (tag) => fakeElement(tag),
  createText: () => ({}),
  createComment: () => ({}),
  setText: () => undefined,
  setElementText: () => undefined,
  insert: () => undefined,
  remove: () => undefined,
  parentNode: () => null,
  nextSibling: () => null,
  patchProp: () => undefined
})

/** Mounts `component` with its template replaced; `state` is its `<script setup>` bindings, refs unwrapped. */
export async function mountScript<T = Record<string, never>>(
  component: unknown,
  props: Record<string, unknown> = {},
  refs: string[] = []
) {
  const script = {
    ...(component as Component),
    render: (): VNode =>
      h(
        'div',
        refs.map((name) => h('div', { ref: name }))
      )
  }
  const bound = reactive({ ...props })
  const app = renderer.createApp({ render: () => h(script as Component, { ...bound, ref: 'c' }) })
  // Components compiled for server rendering ask for its context.
  app.provide(Symbol.for('v-scx'), {})
  const root = app.mount(fakeElement()) as unknown as {
    $refs: { c: { $: { setupState: T } } }
  }
  const state = root.$refs.c.$.setupState
  await nextTick()
  return { state, props: bound, unmount: () => app.unmount() }
}
