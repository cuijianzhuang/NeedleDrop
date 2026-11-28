#!/usr/bin/env node
// Generic music library builder.
//
// Usage:
//   node scripts/build-library.mjs <music-root> [options]
//
// Options:
//   --out <file>     Output JSON (default: <music-root>/records-library.json)
//   --base <prefix>  Prefix for cover/track URLs
//                    (default: ${R2_PUBLIC_URL} — resolved at runtime by the
//                    site's mediaBaseUrl config, see src/config/site.ts)
//   --artist <name>  Default artist for one-level layouts
//                    (Artist is normally read from the parent directory name
//                    in two-level layouts, or from album.json overrides.)
//   --webp           Also write a .webp copy of each cover (requires the
//                    optional `sharp` package; skipped with a note otherwise)
//
// Layouts and album.json overrides are documented in scripts/library-core.mjs.

import fs from 'node:fs'
import path from 'node:path'
import { scanLibrary } from './library-core.mjs'

function parseArgs(argv) {
  const args = { out: null, base: '${R2_PUBLIC_URL}', artist: '', webp: false }
  const positional = []
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--out') args.out = argv[++i]
    else if (a === '--base') args.base = argv[++i]
    else if (a === '--artist') args.artist = argv[++i]
    else if (a === '--webp') args.webp = true
    else positional.push(a)
  }
  return { root: positional[0], ...args }
}

const { root, out, base, artist, webp } = parseArgs(process.argv.slice(2))

if (!root || !fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
  console.error('Usage: node scripts/build-library.mjs <music-root> [--out file] [--base prefix] [--artist name] [--webp]')
  process.exit(1)
}

const { library, warnings } = scanLibrary(root, { base, defaultArtist: artist })
for (const w of warnings) console.warn(`warning: ${w}`)

const outFile = out || path.join(root, 'records-library.json')
fs.writeFileSync(outFile, JSON.stringify(library, null, 2) + '\n', 'utf8')

const trackCount = library.albums.reduce((n, a) => n + a.songs.length, 0)
console.log(`Wrote ${outFile}: ${library.albums.length} albums, ${trackCount} tracks`)

if (webp) {
  let sharp
  try {
    sharp = (await import('sharp')).default
  } catch {
    console.warn('note: --webp requested but the optional `sharp` package is not installed; covers left as-is (npm i -D sharp to enable)')
    process.exit(0)
  }
  // Convert each album cover next to the original and point coverWebp at it.
  for (const album of library.albums) {
    const rel = album.coverSrc.slice(base.length + 1)
    const coverPath = path.join(root, rel)
    const webpPath = coverPath.replace(/\.[^.]+$/, '.webp')
    if (coverPath !== webpPath && fs.existsSync(coverPath)) {
      await sharp(coverPath).webp({ quality: 82 }).toFile(webpPath)
      album.coverWebp = `${base}/${path.relative(root, webpPath).split(path.sep).join('/')}`
    }
  }
  fs.writeFileSync(outFile, JSON.stringify(library, null, 2) + '\n', 'utf8')
  console.log('Added coverWebp entries for converted covers')
}
