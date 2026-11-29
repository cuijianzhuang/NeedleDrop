import { describe, expect, it } from 'vitest'
import {
  angleFromMatrix,
  audioRateFromAngularVelocity,
  rateFromAngularVelocity,
  spinDelayForAngle, scrubTargetTime } from './recordSpin'

describe('rateFromAngularVelocity', () => {
  it('maps LP speed (200°/s) to rate 1', () => {
    expect(rateFromAngularVelocity(200)).toBe(1)
    expect(rateFromAngularVelocity(400)).toBe(2)
    expect(rateFromAngularVelocity(0)).toBe(0)
  })

  it('clamps to ±4 and keeps reverse negative', () => {
    expect(rateFromAngularVelocity(5000)).toBe(4)
    expect(rateFromAngularVelocity(-5000)).toBe(-4)
    expect(rateFromAngularVelocity(-200)).toBe(-1)
  })
})

describe('audioRateFromAngularVelocity', () => {
  it('floors at 0.05 so the element never gets 0 or a negative rate', () => {
    expect(audioRateFromAngularVelocity(0)).toBe(0.05)
    expect(audioRateFromAngularVelocity(-600)).toBe(0.05)
    expect(audioRateFromAngularVelocity(200)).toBe(1)
  })
})

describe('angleFromMatrix', () => {
  it('reads rotation out of a matrix()', () => {
    // rotate(90deg): cos=0, sin=1
    expect(angleFromMatrix('matrix(0, 1, -1, 0, 0, 0)')).toBeCloseTo(90)
    expect(angleFromMatrix('matrix(1, 0, 0, 1, 0, 0)')).toBe(0)
    expect(angleFromMatrix('none')).toBe(0)
    expect(angleFromMatrix('')).toBe(0)
  })
})

describe('spinDelayForAngle', () => {
  it('starts the 20s spin at the matching angle', () => {
    expect(spinDelayForAngle(0)).toBeCloseTo(0)
    expect(spinDelayForAngle(180)).toBeCloseTo(-10)
    expect(spinDelayForAngle(360 + 90)).toBeCloseTo(-5)
    expect(spinDelayForAngle(-90)).toBeCloseTo(-15)
  })
})

describe('scrubTargetTime', () => {
  it('one clockwise revolution advances 12 seconds', () => {
    expect(scrubTargetTime(30, 360, 240)).toBe(42)
    expect(scrubTargetTime(30, 180, 240)).toBe(36)
  })
  it('counter-clockwise rewinds', () => {
    expect(scrubTargetTime(30, -360, 240)).toBe(18)
  })
  it('clamps at both ends, shy of the duration', () => {
    expect(scrubTargetTime(30, -3600, 240)).toBe(0)
    expect(scrubTargetTime(30, 36000, 240)).toBeCloseTo(239.95)
  })
  it('unknown duration leaves the position alone', () => {
    expect(scrubTargetTime(30, 360, NaN)).toBe(30)
    expect(scrubTargetTime(30, 360, 0)).toBe(30)
  })
})
