import { describe, expect, it } from 'vitest'
import {
  generateLoginCode,
  hashLoginCode,
  isValidEmail,
  mintUserSession,
  normalizeEmail,
  validateDisplayName,
  verifyUserSession,
} from '../accounts'

const SECRET = '<MASKED_SECRET_002>'

describe('user sessions', () => {
  it('round-trips a minted token', async () => {
    const token = await mintUserSession(SECRET, 'user-1', 1_700_000_000_000)
    await expect(verifyUserSession(SECRET, token, 1_700_000_100_000)).resolves.toBe('user-1')
  })

  it('rejects tampered, foreign and expired tokens', async () => {
    const token = await mintUserSession(SECRET, 'user-1', 1_700_000_000_000)
    const [payload, sig] = token.split('.')
    await expect(verifyUserSession(SECRET, `${payload}.${sig}x`, 1_700_000_100_000)).resolves.toBeNull()
    await expect(verifyUserSession('other-secret', token, 1_700_000_100_000)).resolves.toBeNull()
    const later = 1_700_000_000_000 + 31 * 24 * 3600_000
    await expect(verifyUserSession(SECRET, token, later)).resolves.toBeNull()
    await expect(verifyUserSession(SECRET, 'garbage', 1_700_000_100_000)).resolves.toBeNull()
    await expect(verifyUserSession(SECRET, '', 1_700_000_100_000)).resolves.toBeNull()
  })
})

describe('login codes', () => {
  it('generates six digits', () => {
    for (let i = 0; i < 20; i++) expect(generateLoginCode()).toMatch(/^\d{6}$/)
  })

  it('hashes deterministically with email normalization', async () => {
    const a = await hashLoginCode('User@Example.com', '123456')
    const b = await hashLoginCode('user@example.com', '123456')
    const c = await hashLoginCode('user@example.com', '123457')
    expect(a).toBe(b)
    expect(a).not.toBe(c)
    expect(a).toMatch(/^[0-9a-f]{64}$/)
  })
})

describe('validation', () => {
  it('normalizes and validates emails', () => {
    expect(normalizeEmail('  Foo@Bar.COM ')).toBe('foo@bar.com')
    expect(isValidEmail('foo@bar.com')).toBe(true)
    expect(isValidEmail('foo@bar')).toBe(false)
    expect(isValidEmail('foo bar@baz.com')).toBe(false)
    expect(isValidEmail('@baz.com')).toBe(false)
  })

  it('validates display names', () => {
    expect(validateDisplayName('  阿 珍  ')).toEqual({ ok: true, name: '阿 珍' })
    expect(validateDisplayName('   ').ok).toBe(false)
    expect(validateDisplayName('x'.repeat(25)).ok).toBe(false)
    expect(validateDisplayName('x'.repeat(24)).ok).toBe(true)
  })
})
