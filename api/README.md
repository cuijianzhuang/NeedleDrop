# needledrop-api

Admin backend Worker for NeedleDrop — see `../ADMIN.md` for the design.

## Resources (already provisioned for the production account)

- D1 database `needledrop` (id in `wrangler.toml`)
- R2 bucket `needledrop-data` — published snapshots under `snapshots/`
  (`library.json`, `config.json`, plus one file per publish version)

## One-time setup (fresh account)

```bash
npx wrangler d1 create needledrop          # put the id in wrangler.toml
npx wrangler r2 bucket create needledrop-data
npx wrangler d1 execute needledrop --remote --config api/wrangler.toml --file api/schema.sql
node scripts/import-library.mjs             # seed D1 from public/ files
```

## Deploy

```bash
npx wrangler deploy --config api/wrangler.toml
```

Pushes to `main` that touch `api/**` deploy automatically via
`.github/workflows/deploy-api.yml`.

## Endpoints

| Route | Auth | Purpose |
|---|---|---|
| `GET /api/health` | – | liveness |
| `GET /api/library` | – | published library snapshot (R2) |
| `GET /api/config` | – | published config snapshot (R2) |
| `/api/admin/*` | session | A2: login, draft CRUD, publish/rollback |
