import { describe, expect, it } from 'vitest'
import { deckCursor, inspectCursor } from '../mapCursor'

describe('map cursor', () => {
  it('live-map/inspect-cursor: a crosshair centred on the pointer, grabbing while dragging', () => {
    // A custom image with its hotspot in the middle, falling back to the plain crosshair.
    expect(inspectCursor).toMatch(/^url\("data:image\/svg\+xml,[^"]+"\) 12 12, crosshair$/)
    expect(deckCursor(false, false)).toBe(inspectCursor)
    expect(deckCursor(true, false)).toBe('grabbing')
    expect(deckCursor(true, true)).toBe('grabbing')
    expect(deckCursor(false, true)).toBe('pointer')
  })
})
