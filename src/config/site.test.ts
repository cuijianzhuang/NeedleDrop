import { describe, expect, it } from 'vitest'
import { mergeSiteConfig, resolveMediaUrl, SITE_DEFAULTS } from './site'

describe('mergeSiteConfig', () => {
  it('falls back to neutral defaults when nothing is configured', () => {
    const config = mergeSiteConfig(null, {})
    expect(config.title).toBe('NeedleDrop')
    expect(config.mediaBaseUrl).toBe('')
    expect(config.statsApiUrl).toBe('')
    expect(config.playerSkin).toBe('vinyl')
  })

  it('uses env fallbacks when site.json leaves fields empty', () => {
    const config = mergeSiteConfig(
      { title: '' },
      { VITE_R2_PUBLIC_URL: 'https://media.example.com/', VITE_BASE_URL: 'https://app.example.com' },
    )
    expect(config.mediaBaseUrl).toBe('https://media.example.com')
    expect(config.baseUrl).toBe('https://app.example.com')
  })

  it('site.json wins over env fallbacks', () => {
    const config = mergeSiteConfig(
      { mediaBaseUrl: 'https://cdn.example.com' },
      { VITE_R2_PUBLIC_URL: 'https://media.example.com' },
    )
    expect(config.mediaBaseUrl).toBe('https://cdn.example.com')
  })

  it('accepts only known player skins', () => {
    expect(mergeSiteConfig({ playerSkin: 'ipod' }, {}).playerSkin).toBe('ipod')
    expect(
      mergeSiteConfig({ playerSkin: 'bogus' as never }, {}).playerSkin,
    ).toBe(SITE_DEFAULTS.playerSkin)
  })
})

describe('resolveMediaUrl', () => {
  it('replaces the placeholder with the configured base', () => {
    expect(
      resolveMediaUrl('${R2_PUBLIC_URL}/Eagles/Hotel California/01.m4a', 'https://media.example.com'),
    ).toBe('https://media.example.com/Eagles/Hotel California/01.m4a')
  })

  it('replaces the placeholder even with no base configured (site-relative)', () => {
    expect(resolveMediaUrl('${R2_PUBLIC_URL}/Eagles/cover.jpg', '')).toBe('/Eagles/cover.jpg')
  })

  it('passes full URLs through unchanged', () => {
    const url = 'https://other.example.com/records/01.m4a'
    expect(resolveMediaUrl(url, 'https://media.example.com')).toBe(url)
  })

  it('leaves plain relative paths unchanged', () => {
    expect(resolveMediaUrl('./local/cover.jpg', 'https://media.example.com')).toBe('./local/cover.jpg')
  })
})
