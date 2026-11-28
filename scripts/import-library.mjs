// Seed the needledrop D1 database from the bundled public files
// (ADMIN.md A1 import path): public/records/records-library.json becomes
// albums/tracks rows, public/site.json becomes site_config rows.
//
// Usage: node scripts/import-library.mjs
// Requires wrangler auth (CLOUDFLARE_API_TOKEN) for the remote database.
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const esc = (s) => String(s ?? '').replace(/'/g, "''")

const library = JSON.parse(readFileSync(join(root, 'public/records/records-library.json'), 'utf8'))
const site = JSON.parse(readFileSync(join(root, 'public/site.json'), 'utf8'))

const stmts = ['DELETE FROM tracks;', 'DELETE FROM albums;', 'DELETE FROM site_config;']
library.albums.forEach((album, i) => {
  stmts.push(
    `INSERT INTO albums (id, artist, title, year, genre, folder, cover_key, sort) VALUES ('${esc(album.id)}', '${esc(album.artist)}', '${esc(album.title)}', '${esc(album.year)}', '${esc(album.genre || '')}', '${esc(album.folder)}', '${esc(album.coverImage)}', ${i});`,
  )
  for (const song of album.songs) {
    stmts.push(
      `INSERT INTO tracks (id, album_id, title, file_key, track_no) VALUES ('${esc(`${album.id}:${song.track}`)}', '${esc(album.id)}', '${esc(song.title)}', '${esc(song.file)}', ${Number(song.track) || 0});`,
    )
  }
})
for (const [key, value] of Object.entries(site)) {
  stmts.push(`INSERT INTO site_config (key, value) VALUES ('${esc(key)}', '${esc(value)}');`)
}

const dir = mkdtempSync(join(tmpdir(), 'needledrop-import-'))
const file = join(dir, 'seed.sql')
writeFileSync(file, stmts.join('\n'))
execFileSync(
  'npx',
  ['wrangler', 'd1', 'execute', 'needledrop', '--remote', '--config', 'api/wrangler.toml', '--file', file],
  { cwd: root, stdio: 'inherit' },
)
console.log(`Imported ${library.albums.length} albums into D1.`)
