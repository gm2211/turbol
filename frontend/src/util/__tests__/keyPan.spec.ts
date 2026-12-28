import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  isTypingTarget,
  keyPanDirection,
  keyPanSpeed,
  keyRotateDirection,
  keyRotateSpeed,
  listenKeyPan
} from '../keyPan'

describe('keyPanDirection', () => {
  it('live-map/wasd-pan: maps W/A/S/D to screen directions', () => {
    expect(keyPanDirection(['KeyW'])).toEqual([0, -1])
    expect(keyPanDirection(['KeyA'])).toEqual([-1, 0])
    expect(keyPanDirection(['KeyS'])).toEqual([0, 1])
    expect(keyPanDirection(['KeyD'])).toEqual([1, 0])
  })

  it('live-map/wasd-pan: moves diagonally at the same speed as straight', () => {
    const [x, y] = keyPanDirection(['KeyW', 'KeyD'])
    expect(Math.hypot(x, y)).toBeCloseTo(1)
    expect(x).toBeGreaterThan(0)
    expect(y).toBeLessThan(0)
  })

  it('stands still when opposite keys cancel or no pan key is held', () => {
    expect(keyPanDirection(['KeyA', 'KeyD'])).toEqual([0, 0])
    expect(keyPanDirection(['KeyQ'])).toEqual([0, 0])
    expect(keyPanDirection([])).toEqual([0, 0])
  })
})

describe('keyRotateDirection', () => {
  it('live-map/qe-rotate: turns counter-clockwise on Q, clockwise on E, and not at all for both or neither', () => {
    expect(keyRotateDirection(['KeyQ'])).toBe(1)
    expect(keyRotateDirection(['KeyE'])).toBe(-1)
    expect(keyRotateDirection(['KeyQ', 'KeyE'])).toBe(0)
    expect(keyRotateDirection(['KeyW'])).toBe(0)
  })

  it('leaves Q and E out of panning', () => {
    expect(keyPanDirection(['KeyQ', 'KeyE'])).toEqual([0, 0])
  })
})

describe('isTypingTarget', () => {
  it('treats text fields as typing and anything else as the map', () => {
    expect(isTypingTarget({ tagName: 'INPUT' } as unknown as EventTarget)).toBe(true)
    expect(isTypingTarget({ tagName: 'TEXTAREA' } as unknown as EventTarget)).toBe(true)
    expect(
      isTypingTarget({ tagName: 'DIV', isContentEditable: true } as unknown as EventTarget)
    ).toBe(true)
    expect(isTypingTarget({ tagName: 'DIV' } as unknown as EventTarget)).toBe(false)
    expect(isTypingTarget(null)).toBe(false)
  })
})

/** A window and animation clock the test drives. */
function keyboard() {
  const listeners = new Map<string, (e: unknown) => void>()
  let frames: ((t: number) => void)[] = []
  let now = 0
  vi.stubGlobal('window', {
    addEventListener: (type: string, fn: (e: unknown) => void) => listeners.set(type, fn),
    removeEventListener: (type: string) => listeners.delete(type)
  })
  vi.stubGlobal('performance', { now: () => now })
  vi.stubGlobal('requestAnimationFrame', (fn: (t: number) => void) => frames.push(fn))
  vi.stubGlobal('cancelAnimationFrame', () => (frames = []))
  const moved = { x: 0, y: 0, turned: 0, ends: 0 }
  const stop = listenKeyPan(
    (dx, dy) => {
      moved.x += dx
      moved.y += dy
    },
    () => moved.ends++,
    (degrees) => (moved.turned += degrees)
  )
  const key = (type: string, code: string, over: object = {}) =>
    listeners.get(type)?.({ code, target: null, preventDefault: () => undefined, ...over })
  return {
    moved,
    stop,
    down: (code: string, over?: object) => key('keydown', code, over),
    up: (code: string) => key('keyup', code),
    blur: () => listeners.get('blur')?.({}),
    /** Runs `n` frames, 16 ms apart. */
    run(n: number) {
      for (let i = 0; i < n; i++) {
        now += 16
        const due = frames
        frames = []
        due.forEach((fn) => fn(now))
      }
    }
  }
}

describe('listenKeyPan', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('live-map/wasd-pan: moves every frame while held, steadily, and ends when let go', () => {
    const k = keyboard()
    k.down('KeyW')
    k.run(10)
    expect(k.moved.y).toBeCloseTo(-keyPanSpeed * 0.16)
    expect(k.moved.x).toBe(0)
    k.up('KeyW')
    k.run(5)
    expect(k.moved.y).toBeCloseTo(-keyPanSpeed * 0.16)
    expect(k.moved.ends).toBe(1)
    k.down('KeyA')
    k.run(10)
    k.blur() // the keyup never comes after switching windows
    k.run(5)
    expect(k.moved.x).toBeCloseTo(-keyPanSpeed * 0.16)
    expect(k.moved.ends).toBe(2)
  })

  it('live-map/wasd-pan: ignores keys typed in a text field or with a modifier', () => {
    const k = keyboard()
    k.down('KeyW', { target: { tagName: 'INPUT' } })
    k.down('KeyS', { metaKey: true })
    k.down('KeyD', { ctrlKey: true })
    k.run(5)
    expect(k.moved).toEqual({ x: 0, y: 0, turned: 0, ends: 0 })
  })

  it('live-map/qe-rotate: Q turns counter-clockwise and E clockwise, continuously, not while typing', () => {
    const k = keyboard()
    k.down('KeyQ')
    k.run(10)
    expect(k.moved.turned).toBeCloseTo(keyRotateSpeed * 0.16)
    k.up('KeyQ')
    k.down('KeyE')
    k.run(20)
    expect(k.moved.turned).toBeCloseTo(-keyRotateSpeed * 0.16)
    k.up('KeyE')
    k.run(1)
    k.down('KeyQ', { target: { tagName: 'TEXTAREA' } })
    k.run(5)
    expect(k.moved.turned).toBeCloseTo(-keyRotateSpeed * 0.16)
    expect([k.moved.x, k.moved.y]).toEqual([0, 0])
  })
})
