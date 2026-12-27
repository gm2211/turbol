/** Just enough of Leaflet for the live map's script: it records layers, markers and listeners. */
type Listener = (event?: unknown) => void

export interface LatLng {
  lat: number
  lng: number
}

function emitter() {
  const listeners = new Map<string, { fn: Listener; once: boolean }[]>()
  const add = (type: string, fn: Listener, once: boolean) => {
    if (!listeners.has(type)) listeners.set(type, [])
    listeners.get(type)!.push({ fn, once })
  }
  const self = {
    on(type: string, fn: Listener) {
      add(type, fn, false)
      return self
    },
    once(type: string, fn: Listener) {
      add(type, fn, true)
      return self
    },
    off(type: string, fn: Listener) {
      listeners.set(
        type,
        (listeners.get(type) ?? []).filter((l) => l.fn !== fn)
      )
      return self
    },
    fire(type: string, event?: unknown) {
      const now = listeners.get(type) ?? []
      listeners.set(
        type,
        now.filter((l) => !l.once)
      )
      for (const l of now) l.fn(event)
      return self
    }
  }
  return self
}

const toLatLng = (v: [number, number] | LatLng): LatLng =>
  Array.isArray(v) ? { lat: v[0], lng: v[1] } : v

function bounds(c: LatLng, half = { lat: 10, lng: 20 }) {
  const b = {
    getSouth: () => c.lat - half.lat,
    getNorth: () => c.lat + half.lat,
    getWest: () => c.lng - half.lng,
    getEast: () => c.lng + half.lng,
    getNorthWest: () => ({ lat: c.lat + half.lat, lng: c.lng - half.lng }),
    getSouthEast: () => ({ lat: c.lat - half.lat, lng: c.lng + half.lng }),
    getCenter: () => c,
    pad: () => b,
    contains: () => true
  }
  return b
}

const point = (x: number, y: number) => ({
  x,
  y,
  divideBy: (n: number) => point(x / n, y / n),
  floor: () => point(Math.floor(x), Math.floor(y))
})

function makeMap() {
  let center: LatLng = { lat: 0, lng: 0 }
  let zoom = 0
  const layers = new Set<unknown>()
  return Object.assign(emitter(), {
    layers,
    setView(c: [number, number] | LatLng, z: number) {
      center = toLatLng(c)
      zoom = z
      return this
    },
    panTo(c: [number, number] | LatLng) {
      center = toLatLng(c)
      return this
    },
    fitBounds: () => undefined,
    getCenter: () => center,
    getZoom: () => zoom,
    getBounds: () => bounds(center),
    project: (p: LatLng, z: number) =>
      point((256 * 2 ** z * (p.lng + 180)) / 360, (256 * 2 ** z * (90 - p.lat)) / 180),
    removeLayer: (l: unknown) => layers.delete(l),
    getContainer: () => ({
      addEventListener: () => undefined,
      removeEventListener: () => undefined
    }),
    invalidateSize: () => undefined,
    closePopup: () => undefined,
    remove: () => undefined,
    _rawPanBy: () => undefined
  })
}

function makeLayer<E extends object>(extra: E) {
  return Object.assign(
    emitter(),
    {
      addTo(target: { layers: Set<unknown> }) {
        target.layers.add(this)
        return this
      }
    },
    extra
  )
}

export function fakeLeaflet() {
  const created = {
    maps: [] as ReturnType<typeof makeMap>[],
    tiles: [] as TileLayer[],
    markers: [] as Marker[],
    polylines: [] as { points: unknown; options: Record<string, unknown> }[]
  }

  interface TileLayer {
    url: string
    options: Record<string, unknown>
    opacity: number
    loading: boolean
    layers?: unknown
  }

  class Marker {
    latlng: LatLng
    options: Record<string, unknown>
    tooltip?: string
    popup?: unknown
    popupOpen = false
    group?: unknown
    constructor(latlng: [number, number] | LatLng, options: Record<string, unknown> = {}) {
      this.latlng = toLatLng(latlng)
      this.options = { ...options }
      created.markers.push(this)
    }
    addTo(target: { layers: Set<unknown> }) {
      target.layers.add(this)
      this.group = target
      return this
    }
    bindPopup(content: unknown) {
      this.popup = content
      return this
    }
    bindTooltip(label: string) {
      this.tooltip = label
      return this
    }
    openPopup() {
      this.popupOpen = true
      return this
    }
    getLatLng() {
      return this.latlng
    }
    setLatLng(v: [number, number] | LatLng) {
      this.latlng = toLatLng(v)
      return this
    }
    setRadius(r: number) {
      this.options.radius = r
      return this
    }
    static extend() {
      return class extends Marker {}
    }
  }

  const layerGroup = () => {
    const layers = new Set<unknown>()
    return makeLayer({
      layers,
      removeLayer: (l: unknown) => layers.delete(l),
      clearLayers: () => layers.clear()
    })
  }

  const L = {
    map: () => {
      const m = makeMap()
      created.maps.push(m)
      return m
    },
    tileLayer: (url: string, options: Record<string, unknown>) => {
      const layer = makeLayer({
        url,
        options,
        opacity: options.opacity as number,
        loading: true,
        setOpacity(o: number) {
          this.opacity = o
          return this
        },
        setZIndex() {
          return this
        },
        isLoading() {
          return this.loading
        }
      })
      created.tiles.push(layer)
      return layer
    },
    layerGroup,
    marker: (latlng: [number, number], options: Record<string, unknown>) =>
      new Marker(latlng, options),
    CircleMarker: Marker,
    divIcon: (options: Record<string, unknown>) => options,
    polyline: (points: unknown, options: Record<string, unknown>) => {
      created.polylines.push({ points, options })
      return makeLayer({})
    },
    canvas: () => ({}),
    point,
    control: { zoom: () => ({ addTo: () => undefined }) },
    latLngBounds: () => bounds({ lat: 0, lng: 0 }),
    Util: {
      template: (url: string, data: Record<string, number>) =>
        url.replace(/\{(\w)\}/g, (_, k) => String(data[k]))
    }
  }
  return { L, created, Marker }
}
