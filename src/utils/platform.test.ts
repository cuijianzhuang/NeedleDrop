import { describe, expect, it } from 'vitest'
import { isIOSPlatform } from './platform'

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'
const IPAD_OLD = 'Mozilla/5.0 (iPad; CPU OS 16_0 like Mac OS X) AppleWebKit/605.1.15'
const IPAD_DESKTOP_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15'
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36'
const ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36'
const WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0 Safari/537.36'

describe('isIOSPlatform', () => {
  it('detects iPhone and classic iPad UAs', () => {
    expect(isIOSPlatform(IPHONE, 5)).toBe(true)
    expect(isIOSPlatform(IPAD_OLD, 5)).toBe(true)
  })
  it('detects iPadOS desktop UA only with multi-touch', () => {
    expect(isIOSPlatform(IPAD_DESKTOP_UA, 5)).toBe(true)
    expect(isIOSPlatform(IPAD_DESKTOP_UA, 0)).toBe(false)
  })
  it('leaves Macs, Android and Windows alone', () => {
    expect(isIOSPlatform(MAC, 0)).toBe(false)
    expect(isIOSPlatform(ANDROID, 5)).toBe(false)
    expect(isIOSPlatform(WINDOWS, 0)).toBe(false)
  })
})
