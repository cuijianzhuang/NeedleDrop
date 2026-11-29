# Backend + frontend: ONE Worker deployment

NeedleDrop ships as a **single Cloudflare Worker** (`needledrop`):
the Worker serves the built frontend from Workers Static Assets and
answers `/api/*` and `/media/*` itself. There is no Pages project and
no second Worker.

```
api/
  wrangler.toml        → Worker config: assets (../dist) + D1/R2 bindings
  src/index.ts         → entry: /api|/media → handler, else static assets
  src/handler.ts       → the whole backend (auth, draft, publish)
  src/workers-types.d.ts
  schema.sql           → D1 schema
scripts/import-library.mjs → seed D1 from the bundled public/ files
```

Deploy (also what `.github/workflows/deploy.yml` runs on every push to
main):

```bash
npm run build
npx wrangler deploy --config api/wrangler.toml
```

## Resources (already provisioned for the production account)

- D1 database `needledrop` (bound as `DB`, see `api/wrangler.toml`)
- R2 bucket `needledrop-data` (bound as `MEDIA`) — published snapshots
  under `snapshots/`, uploads under `uploads/`

## Secrets (Worker secrets)

```bash
npx wrangler secret put SESSION_SECRET --config api/wrangler.toml     # random; signs session cookies
npx wrangler secret put ADMIN_SETUP_TOKEN --config api/wrangler.toml  # one-time first-run setup gate
```

First run: open `/admin`, enter the setup token and a password; the
page returns the TOTP secret once for the authenticator app. Afterwards
the setup endpoint refuses.

## One-time setup (fresh account)

```bash
npx wrangler d1 create needledrop          # put the id in wrangler.toml
npx wrangler r2 bucket create needledrop-data
npx wrangler d1 execute needledrop --remote --file api/schema.sql
node scripts/import-library.mjs
```

## Endpoints

| Route | Auth | Purpose |
|---|---|---|
| `GET /api/health` | – | liveness |
| `GET /api/library` | – | published library snapshot (R2) |
| `GET /api/config` | – | published config snapshot (R2) |
| `GET /media/<key>` | – | uploaded media stored in R2 |
| `POST /api/admin/setup` | setup token | first-run: set password, get TOTP secret |
| `POST /api/admin/login` | password+TOTP | session cookie (7 days, HttpOnly) |
| `GET /api/admin/status` | – | `{ setupDone, authed }` |
| `GET /api/admin/draft` | session | draft albums+tracks+config from D1 |
| `PUT /api/admin/albums/:id` | session | upsert album incl. track list |
| `DELETE /api/admin/albums/:id` | session | delete album + tracks |
| `PUT /api/admin/config` | session | save site config draft |
| `POST /api/admin/upload` | session | multipart file → R2, returns media URL |
| `POST /api/admin/publish` | session | render snapshots, record version (keep 10) |
| `GET /api/admin/versions` | session | publish history |
| `POST /api/admin/rollback` | session | restore a version's snapshots |
| `GET /api/admin/audit` | session | last 100 audit entries |
