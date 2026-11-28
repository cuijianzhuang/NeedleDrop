# Backend (Pages Functions)

The admin backend is **not a separate deployment**: it ships inside the
NeedleDrop Pages project as Pages Functions (`functions/` at the repo
root), so the frontend and backend deploy together, same origin.

```
functions/
  api/[[route]].ts     → all /api/* requests
  media/[[path]].ts    → uploaded media from R2
  _lib/handler.ts      → the whole backend (auth, draft, publish)
  _lib/workers-types.d.ts
api/
  schema.sql           → D1 schema
  (this README)
scripts/import-library.mjs → seed D1 from the bundled public/ files
```

## Resources (already provisioned for the production account)

- D1 database `needledrop` (bound as `DB`, see root `wrangler.toml`)
- R2 bucket `needledrop-data` (bound as `MEDIA`) — published snapshots
  under `snapshots/`, uploads under `uploads/`

## Secrets (Pages project env vars, per environment)

```bash
npx wrangler pages secret put SESSION_SECRET     # random; signs session cookies
npx wrangler pages secret put ADMIN_SETUP_TOKEN  # one-time first-run setup gate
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
