import { describe, expect, it } from 'vitest'
import { angleFromCenter, deltaAngle, volumeFromDrag } from './ipodWheel'

describe('angleFromCenter', () => {
  it('measures clockwise angles from east', () => {
    expect(angleFromCenter(10, 0, 0, 0)).toBeCloseTo(0)
    expect(angleFromCenter(0, 10, 0, 0)).toBeCloseTo(90)
    expect(angleFromCenter(-10, 0, 0, 0)).toBeCloseTo(180)
    expect(angleFromCenter(0, -10, 0, 0)).toBeCloseTo(270)
  })
})

describe('deltaAngle', () => {
  it('takes the shortest way around the wrap', () => {
    expect(deltaAngle(350, 10)).toBe(20)
    expect(deltaAngle(10, 350)).toBe(-20)
    expect(deltaAngle(0, 90)).toBe(90)
  })
})

describe('volumeFromDrag', () => {
  it('maps a full revolution to the full range and clamps', () => {
    expect(volumeFromDrag(0.2, 180)).toBeCloseTo(0.7)
    expect(volumeFromDrag(0.2, -180)).toBe(0)
    expect(volumeFromDrag(0.9, 180)).toBe(1)
  })
})
