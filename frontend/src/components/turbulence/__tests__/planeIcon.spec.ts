import { describe, expect, it, vi } from 'vitest'
import { categoryColors, type TurbulenceCategory } from '@/api/turbulence'
import { planeFill, planeIcon, ringColor } from '../planeIcon'

vi.mock('leaflet', () => ({
  default: {
    divIcon: (options: object) => options,
    CircleMarker: { extend: () => class {} }
  }
}))

const categories: TurbulenceCategory[] = [
  'NoData',
  'Smooth',
  'Light',
  'Moderate',
  'Severe',
  'Extreme'
]
const html = (c: TurbulenceCategory) =>
  (planeIcon(c, 90) as unknown as { options?: never; html: string }).html

describe('plane icons', () => {
  it('live-map/neutral-planes-with-turbulence-ring: rings only Light or worse, in the category colour', () => {
    expect(categories.map(ringColor)).toEqual([
      undefined,
      undefined,
      categoryColors.Light,
      categoryColors.Moderate,
      categoryColors.Severe,
      categoryColors.Extreme
    ])
    for (const c of categories) {
      expect(html(c)).toContain(`fill="${planeFill}"`)
      expect(html(c).includes('<circle')).toBe(ringColor(c) !== undefined)
    }
    expect(html('Severe')).toContain(`stroke="${categoryColors.Severe}"`)
  })
})
