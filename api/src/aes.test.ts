import { describe, expect, it } from 'vitest'
import { aes128EcbEncryptBytes, aes128EcbEncryptHex } from './aes'

const hexOf = (bytes: Uint8Array) =>
  [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')

describe('aes128EcbEncryptBytes', () => {
  it('matches the FIPS-197 AES-128 test vector', () => {
    const key = new Uint8Array(Array.from({ length: 16 }, (_, i) => i))
    const block = new Uint8Array([
      0x00, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88, 0x99, 0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff,
    ])
    const cipher = aes128EcbEncryptBytes(block, key)
    // First block is the FIPS-197 ciphertext; a full PKCS#7 padding
    // block follows because the input is exactly one block.
    expect(hexOf(cipher.subarray(0, 16))).toBe('69c4e0d86a7b0430d8cdb78070b4c55a')
    expect(cipher.length).toBe(32)
  })
})

describe('aes128EcbEncryptHex', () => {
  it('matches node:crypto aes-128-ecb for a realistic eapi payload', () => {
    expect(
      aes128EcbEncryptHex(
        '/api/cloudsearch/pc-36cd479b6b5-{"s":"test"}-36cd479b6b5-abcdef',
        'e82ckenh8dichen8',
      ),
    ).toBe(
      '2B5D64177AA6460FBAA3DCB1285E28954BBB4F7556E09B0FB25750F12398BB505ED15D1B867F700368ED5229193B44B8A65D109BC1C87BC391126504321CA284',
    )
  })
})
