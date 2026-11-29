import { describe, expect, it } from 'vitest'
import { loadSiteConfig, mergeSiteConfig, resolveMediaUrl, resolvePlayerSkin, SITE_DEFAULTS } from './site'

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

describe('loadSiteConfig published overlay (ADMIN.md A1)', () => {
  const fakeFetch = (published: unknown, publishedOk = true) => {
    return (async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === '/site.json') {
        return {
          ok: true,
          headers: { get: () => 'application/json' },
          json: async () => ({ title: 'Bundled', apiBaseUrl: 'https://api.example.com/' }),
        } as unknown as Response
      }
      if (url === 'https://api.example.com/api/config') {
        return {
          ok: publishedOk,
          headers: { get: () => 'application/json' },
          json: async () => published,
        } as unknown as Response
      }
      throw new Error(`unexpected fetch ${url}`)
    }) as typeof fetch
  }

  it('published config wins over the bundled site.json', async () => {
    const config = await loadSiteConfig(fakeFetch({ title: 'Published' }))
    expect(config.title).toBe('Published')
    // The API base itself always comes from the bundled config.
    expect(config.apiBaseUrl).toBe('https://api.example.com')
  })

  it('falls back to the bundled config when the API fails', async () => {
    const config = await loadSiteConfig(fakeFetch(null, false))
    expect(config.title).toBe('Bundled')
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

describe('resolvePlayerSkin', () => {
  it('mobile always gets the iPod skin', () => {
    expect(resolvePlayerSkin('vinyl', true)).toBe('ipod')
    expect(resolvePlayerSkin('ipod', true)).toBe('ipod')
  })

  it('desktop follows the configured skin', () => {
    expect(resolvePlayerSkin('vinyl', false)).toBe('vinyl')
    expect(resolvePlayerSkin('ipod', false)).toBe('ipod')
  })
})
