import { describe, expect, it } from 'vitest'
import { clampIndex, transformForOffset, wheelSteps } from './coverFlowMotion'

describe('clampIndex', () => {
  it('clamps into the album range', () => {
    expect(clampIndex(-2, 10)).toBe(0)
    expect(clampIndex(99, 10)).toBe(9)
    expect(clampIndex(3, 10)).toBe(3)
    expect(clampIndex(3, 0)).toBe(0)
  })
})

describe('transformForOffset (reference geometry, halfWidth 600)', () => {
  it('centers the focused cover at translateZ(50px)', () => {
    const s = transformForOffset(0, 600, false)
    expect(s.transform).toBe(
      'translateX(460px) translateY(0px) translateZ(50px) rotateY(0deg) scale(1)',
    )
    expect(s.zIndex).toBe(20)
  })

  it('angles side covers 65° at scale 0.85, first one 180px out', () => {
    const right = transformForOffset(1, 600, false)
    expect(right.transform).toBe(
      'translateX(640px) translateY(21px) translateZ(-20px) rotateY(-65deg) scale(0.85)',
    )
    expect(right.zIndex).toBe(9)
    const left = transformForOffset(-1, 600, false)
    expect(left.transform).toContain('translateX(280px)')
    expect(left.transform).toContain('rotateY(65deg)')
  })

  it('steps further side covers by 100px', () => {
    expect(transformForOffset(2, 600, false).transform).toContain('translateX(740px)')
    expect(transformForOffset(-3, 600, false).transform).toContain('translateX(80px)')
  })

  it('lifts and brightens the hovered cover', () => {
    const center = transformForOffset(0, 600, true)
    expect(center.transform).toContain('translateY(-20px)')
    expect(center.filter).toBe('brightness(1.05)')
    const side = transformForOffset(1, 600, true)
    expect(side.transform).toContain('translateY(1px)')
  })

  it('hides covers beyond ±5', () => {
    expect(transformForOffset(6, 600, false).visibility).toBe('hidden')
    expect(transformForOffset(-6, 600, false).visibility).toBe('hidden')
    expect(transformForOffset(5, 600, false).visibility).toBeUndefined()
  })
})

describe('wheelSteps', () => {
  it('steps once per 50 accumulated pixels and resets', () => {
    expect(wheelSteps(0, 30)).toEqual({ steps: 0, rest: 30 })
    expect(wheelSteps(30, 25)).toEqual({ steps: 1, rest: 0 })
    expect(wheelSteps(0, -60)).toEqual({ steps: -1, rest: 0 })
    expect(wheelSteps(-20, -20)).toEqual({ steps: 0, rest: -40 })
  })
})
