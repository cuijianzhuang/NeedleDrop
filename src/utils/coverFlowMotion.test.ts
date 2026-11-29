import { describe, expect, it } from 'vitest'
import {
  approach,
  clampPosition,
  momentumTarget,
  opacityForOffset,
  rotationForOffset,
  wheelToTarget,
} from './coverFlowMotion'

describe('clampPosition', () => {
  it('clamps into the album range', () => {
    expect(clampPosition(-2, 10)).toBe(0)
    expect(clampPosition(99, 10)).toBe(9)
    expect(clampPosition(3.5, 10)).toBe(3.5)
    expect(clampPosition(3, 0)).toBe(0)
  })
})

describe('wheelToTarget', () => {
  it('moves a fraction of an album per wheel burst', () => {
    expect(wheelToTarget(0, 150, 0, 10)).toBeCloseTo(1)
    expect(wheelToTarget(2, -75, 0, 10)).toBeCloseTo(1.5)
  })

  it('normalizes line-mode deltas (Firefox)', () => {
    expect(wheelToTarget(0, 3, 1, 10)).toBeCloseTo((3 * 33) / 150)
  })

  it('clamps at both ends', () => {
    expect(wheelToTarget(9, 500, 0, 10)).toBe(9)
    expect(wheelToTarget(0, -500, 0, 10)).toBe(0)
  })
})

describe('momentumTarget', () => {
  it('projects the flick and snaps to the nearest album', () => {
    expect(momentumTarget(2.1, 0, 10)).toBe(2)
    expect(momentumTarget(2.1, 0.01, 10)).toBe(4) // 2.1 + 1.6 -> 3.7 -> 4
    expect(momentumTarget(2.1, -0.01, 10)).toBe(1) // 2.1 - 1.6 -> 0.5 -> 1 (rounds to 1? 0.5 rounds up)
  })

  it('clamps the projection', () => {
    expect(momentumTarget(8, 0.05, 10)).toBe(9)
    expect(momentumTarget(1, -0.05, 10)).toBe(0)
  })
})

describe('approach', () => {
  it('moves towards the target and lands exactly when close', () => {
    const next = approach(0, 5, 16)
    expect(next).toBeGreaterThan(0)
    expect(next).toBeLessThan(5)
    expect(approach(4.9999, 5, 16)).toBe(5)
    expect(approach(5, 5, 16)).toBe(5)
  })
})

describe('rotationForOffset', () => {
  it('turns progressively near the center, fully angled outside', () => {
    expect(rotationForOffset(0)).toBe(0)
    expect(rotationForOffset(0.5)).toBeCloseTo(-27)
    expect(rotationForOffset(-0.5)).toBeCloseTo(27)
    expect(rotationForOffset(1)).toBe(-54)
    expect(rotationForOffset(4)).toBe(-54)
    expect(rotationForOffset(-4)).toBe(54)
  })
})

describe('opacityForOffset', () => {
  it('is opaque inside the window and fades at the edge', () => {
    expect(opacityForOffset(0)).toBe(1)
    expect(opacityForOffset(4)).toBe(1)
    expect(opacityForOffset(4.5)).toBeCloseTo(0.5)
    expect(opacityForOffset(5)).toBe(0)
    expect(opacityForOffset(-6)).toBe(0)
  })
})
