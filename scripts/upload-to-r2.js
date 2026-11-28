// Upload the media files referenced by a library JSON to Cloudflare R2.
//
// Usage:
//   node scripts/upload-to-r2.js [--root <dir>] [--library <file>] [--dry-run]
//
// Defaults: --root public/records, --library <root>/records-library.json.
// Only files actually referenced by the library (covers + tracks) are
// uploaded, under the same relative key the library points at, so a library
// built by scripts/build-library.mjs from the same root lines up 1:1.
// The library JSON itself is NOT rewritten — its ${R2_PUBLIC_URL}
// placeholders stay portable and are resolved at runtime (site.json).
//
// Credentials come from .env: R2_ACCOUNT_ID, R2_ACCESS_KEY_ID,
// R2_SECRET_ACCESS_KEY, R2_BUCKET_NAME.
import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { S3Client, ListBucketsCommand, PutObjectCommand } from '@aws-sdk/client-s3';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const CONTENT_TYPES = {
  '.m4a': 'audio/mp4',
  '.mp3': 'audio/mpeg',
  '.flac': 'audio/flac',
  '.aac': 'audio/aac',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
};

function parseArgs(argv) {
  const args = { root: path.join(__dirname, '../public/records'), library: null, dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--root') args.root = path.resolve(argv[++i]);
    else if (argv[i] === '--library') args.library = path.resolve(argv[++i]);
    else if (argv[i] === '--dry-run') args.dryRun = true;
  }
  args.library = args.library || path.join(args.root, 'records-library.json');
  return args;
}

// Turn a library src into the root-relative key: strip the
// ${R2_PUBLIC_URL} placeholder or a leading ./ or / .
function srcToKey(src) {
  return src
    .replace(/^\$\{R2_PUBLIC_URL\}\/?/, '')
    .replace(/^\.\//, '')
    .replace(/^\//, '');
}

function collectFiles(library) {
  const keys = new Set();
  for (const album of library.albums || []) {
    if (album.coverSrc) keys.add(srcToKey(album.coverSrc));
    if (album.coverWebp) keys.add(srcToKey(album.coverWebp));
    for (const song of album.songs || []) {
      if (song.src) keys.add(srcToKey(song.src));
    }
  }
  return [...keys].sort();
}

async function main() {
  const args = parseArgs(process.argv.slice(2));

  const required = ['R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET_NAME'];
  const missing = required.filter((v) => !process.env[v]);
  if (missing.length > 0 && !args.dryRun) {
    console.error(`Missing environment variables: ${missing.join(', ')} (see .env.example)`);
    process.exit(1);
  }

  const library = JSON.parse(fs.readFileSync(args.library, 'utf8'));
  const keys = collectFiles(library);
  console.log(`Library references ${keys.length} files under ${args.root}`);

  let client = null;
  if (!args.dryRun) {
    client = new S3Client({
      region: 'auto',
      endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
      credentials: {
        accessKeyId: process.env.R2_ACCESS_KEY_ID,
        secretAccessKey: process.env.R2_SECRET_ACCESS_KEY,
      },
    });
    const buckets = await client.send(new ListBucketsCommand({}));
    if (!buckets.Buckets.some((b) => b.Name === process.env.R2_BUCKET_NAME)) {
      console.error(`Bucket "${process.env.R2_BUCKET_NAME}" does not exist or is not accessible.`);
      process.exit(1);
    }
  }

  let uploaded = 0;
  let skipped = 0;
  for (const key of keys) {
    const localPath = path.join(args.root, ...decodeURIComponent(key).split('/'));
    if (!fs.existsSync(localPath)) {
      console.warn(`missing locally, skipped: ${key}`);
      skipped++;
      continue;
    }
    if (args.dryRun) {
      console.log(`would upload: ${key}`);
      uploaded++;
      continue;
    }
    const ext = path.extname(localPath).toLowerCase();
    await client.send(
      new PutObjectCommand({
        Bucket: process.env.R2_BUCKET_NAME,
        Key: key,
        Body: fs.readFileSync(localPath),
        ContentType: CONTENT_TYPES[ext] || 'application/octet-stream',
      }),
    );
    uploaded++;
    console.log(`uploaded: ${key}`);
  }
  console.log(`Done: ${uploaded} uploaded${args.dryRun ? ' (dry run)' : ''}, ${skipped} missing locally.`);
}

main().catch((err) => {
  console.error('Upload failed:', err);
  process.exit(1);
});
