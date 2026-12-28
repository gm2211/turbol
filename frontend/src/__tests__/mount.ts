/**
 * Mounts a real `.vue` component with no DOM, so its script, template and events run as they do in the page.
 *
 * Vitest (node environment) compiles SFCs for server rendering: the `<script setup>` is the real one, and the template
 * is compiled again here for the client, onto an in-memory tree. Vuetify elements (`<v-btn>`) become plain elements of
 * the same name, keeping their attributes and listeners.
 */
import { readFileSync } from 'node:fs'
import * as nodeModule from 'node:module'
import ts from 'typescript'
import * as Vue from 'vue'
import { compileScript, compileTemplate, parse } from 'vue/compiler-sfc'

// Vuetify's components import their stylesheets, which Node can't load: they're empty here.
type Hooks = {
  load(url: string, context: unknown, next: (url: string, context: unknown) => unknown): unknown
}
;(nodeModule as unknown as { registerHooks(h: Hooks): void }).registerHooks({
  load: (url, context, next) =>
    url.endsWith('.css')
      ? { format: 'module', source: '', shortCircuit: true }
      : next(url, context)
})

export interface Node {
  tag: string
  text: string
  props: Record<string, unknown>
  children: Node[]
  parent: Node | null
  style: Record<string, string>
  listeners: Record<string, ((e: unknown) => void)[]>
  [key: string]: unknown
}

function node(tag: string, text = ''): Node {
  const n: Node = {
    tag,
    text,
    props: {},
    children: [],
    parent: null,
    style: {},
    listeners: {},
    value: '',
    addEventListener(type: string, fn: (e: unknown) => void) {
      ;(n.listeners[type] ??= []).push(fn)
    },
    removeEventListener(type: string, fn: (e: unknown) => void) {
      n.listeners[type] = (n.listeners[type] ?? []).filter((f) => f !== fn)
    },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 200 })
  }
  return n
}

const renderer = Vue.createRenderer<Node, Node>({
  createElement: (tag) => node(tag),
  createText: (text) => node('#text', text),
  createComment: () => node('#comment'),
  setText: (n, text) => {
    n.text = text
  },
  setElementText: (el, text) => {
    el.children = [Object.assign(node('#text', text), { parent: el })]
  },
  insert: (child, parent, anchor) => {
    remove(child)
    child.parent = parent
    const at = anchor ? parent.children.indexOf(anchor) : -1
    if (at < 0) parent.children.push(child)
    else parent.children.splice(at, 0, child)
  },
  remove,
  parentNode: (n) => n.parent,
  nextSibling: (n) => n.parent?.children[n.parent.children.indexOf(n) + 1] ?? null,
  patchProp: (el, key, _prev, next) => {
    if (key === 'style') Object.assign(el.style, next ?? {})
    el.props[key] = next
  }
})

function remove(child: Node) {
  const siblings = child.parent?.children
  if (siblings) siblings.splice(siblings.indexOf(child), 1)
  child.parent = null
}

type Component = any

const renders = new Map<string, unknown>()
function clientRender(file: string): unknown {
  let render = renders.get(file)
  if (!render) {
    const { descriptor } = parse(readFileSync(file, 'utf8'), { filename: file })
    const { bindings } = compileScript(descriptor, { id: 'test' })
    const { code, errors } = compileTemplate({
      source: descriptor.template!.content,
      filename: file,
      id: 'test',
      compilerOptions: { bindingMetadata: bindings, expressionPlugins: ['typescript'] }
    })
    if (errors.length) throw new Error(String(errors[0]))
    const js = ts.transpileModule(code, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
    }).outputText
    const exports: Record<string, unknown> = {}
    new Function('require', 'exports', js)(() => Vue, exports)
    renders.set(file, (render = exports.render))
  }
  return render
}

/** A compiled SFC, ready to mount here; `stubs` replace the child components its script imports, by name. */
export function prepare(component: Component, stubs: Record<string, Component> = {}): Component {
  return {
    ...component,
    ssrRender: undefined,
    render: clientRender(component.__file),
    setup(props: unknown, context: unknown) {
      const bindings = component.setup?.(props, context)
      for (const [name, stub] of Object.entries(stubs)) if (name in bindings) bindings[name] = stub
      return bindings
    }
  }
}

/** A child component that renders nothing but its name, and remembers the props it was last given. */
export function stub(name: string, seen: Record<string, any> = {}): Component {
  return Vue.defineComponent({
    name,
    inheritAttrs: false,
    setup(_props, { attrs }) {
      return () => {
        seen[name] = { ...attrs }
        return Vue.h(name, { ...attrs })
      }
    }
  })
}

const vuetifyTags = [
  'alert app app-bar autocomplete avatar bottom-navigation btn btn-toggle card chip container icon',
  'img main progress-circular progress-linear range-slider slider switch text-field'
]
  .join(' ')
  .split(' ')

export function mount(
  component: Component,
  props: Record<string, unknown> = {},
  setup: (app: ReturnType<typeof renderer.createApp>) => void = () => undefined
) {
  const root = node('root')
  const state = Vue.reactive({ props })
  const app = renderer.createApp({ render: () => Vue.h(component, state.props) })
  for (const tag of vuetifyTags) {
    const name = `v-${tag}`
    app.component(name, {
      inheritAttrs: false,
      setup:
        (_p: unknown, { attrs, slots }: any) =>
        () =>
          Vue.h(name, { ...attrs }, slots.default?.())
    })
  }
  // What the server-rendering build of a setup asks for.
  app.provide(Symbol.for('v-scx'), {})
  app.config.warnHandler = () => undefined
  setup(app)
  app.mount(root)
  return {
    root,
    setProps: (next: Record<string, unknown>) => Object.assign(state.props, next),
    unmount: () => app.unmount(),
    all: (match: (n: Node) => boolean) => findAll(root, match),
    text: () => textOf(root)
  }
}

export function findAll(n: Node, match: (n: Node) => boolean): Node[] {
  return [...(match(n) ? [n] : []), ...n.children.flatMap((c) => findAll(c, match))]
}

export const hasClass = (name: string) => (n: Node) =>
  String(n.props.class ?? '')
    .split(/\s+/)
    .includes(name)

/** The visible text under a node, whitespace collapsed; `v-show`n-away parts are left out. */
export function textOf(n: Node): string {
  const walk = (x: Node): string =>
    x.style.display === 'none'
      ? ''
      : x.tag === '#text'
        ? x.text
        : x.children.map(walk).join(x.tag === '#text' ? '' : ' ')
  return walk(n).replace(/\s+/g, ' ').trim()
}

/** Calls the listener a template bound, as a click or a component's event would. */
export async function fire(n: Node, event: string, payload?: unknown): Promise<void> {
  const name = 'on' + event.charAt(0).toUpperCase() + event.slice(1)
  for (const fn of [n.props[name]].flat()) (fn as ((e: unknown) => void) | undefined)?.(payload)
  for (const fn of n.listeners[event] ?? []) fn(payload)
  await settle()
}

/** Lets promises and the re-render they cause run. */
export async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await Promise.resolve()
  await Vue.nextTick()
}
