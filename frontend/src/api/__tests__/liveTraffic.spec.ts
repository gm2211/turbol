import { describe, expect, it } from 'vitest'
import { cropTraffic } from '../traffic'
import { parseRouteQuery } from '../flights'
import type { AircraftView } from '../turbulence'

const plane = (
  hex: string,
  positionTime: number,
  over: Partial<AircraftView> = {}
): AircraftView => ({
  hex,
  lat: 40,
  lon: -100,
  onGround: false,
  groundSpeedKts: 480,
  trackDeg: 90,
  aircraftClass: 'Medium',
  category: 'Smooth',
  positionTime,
  ...over
})
const view = { south: 30, west: -110, north: 50, east: -90 }

describe('live traffic', () => {
  it('live-map/wide-views-fill-in: dead-reckons older reports so they line up with fresh ones', () => {
    const reply = {
      serverTime: 100_000,
      complete: false,
      aircraft: [plane('old', 40_000), plane('new', 100_000), plane('out', 100_000, { lat: 60 })]
    }
    const { aircraft, complete } = cropTraffic(reply, view)
    expect(complete).toBe(false)
    expect(aircraft.map((a) => a.hex)).toEqual(['old', 'new'])
    // 480 kt for a minute is 14.8 km, about 0.174° of longitude at 40° N.
    expect(aircraft[0]!.lon).toBeCloseTo(-99.826, 2)
    expect(aircraft[1]!.lon).toBe(-100)
  })

  it('live-map/add-flight-by-route: reads two airport codes, IATA or ICAO, as a route', () => {
    for (const q of ['JFK LAX', 'jfk-lax', 'JFK→LAX', 'JFK to LAX', ' jfk – lax '])
      expect(parseRouteQuery(q)).toEqual(['JFK', 'LAX'])
    expect(parseRouteQuery('KJFK KLAX')).toEqual(['KJFK', 'KLAX'])
    for (const q of ['UA1517', 'JFK', 'UAL 1517']) expect(parseRouteQuery(q)).toBeUndefined()
  })
})
