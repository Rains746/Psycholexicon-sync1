# Psycholexicon Sync — Deployment, Operations & Recovery Guide

## 1. Environment Configuration

Copy `.env.example` to `.env` and populate all required values. **Never commit `.env` or production secrets to Git.**

| Variable | Required | Description |
| :--- | :--- | :--- |
| `NODE_ENV` | Yes | `production` or `development` |
| `PORT` | Yes | Backend HTTP port (default `4000`) |
| `DATABASE_URL` | Prod | PostgreSQL connection string (`postgres://user:pass@host:5432/psycholexicon_sync`). When omitted, falls back to local `sql.js` SQLite (`SQLITE_PATH`). |
| `SQLITE_PATH` | Dev | Local SQLite file path when `DATABASE_URL` is unset (default `./data/psycholexicon_sync.sqlite`). |
| `JWT_SECRET` | Yes | Cryptographically random secret (>= 32 bytes). Generate via `openssl rand -hex 32`. |
| `JWT_EXPIRES_IN` | No | Token TTL (default `12h`). |
| `CORS_ORIGINS` | Yes | Comma-separated allowed Admin Dashboard origins (e.g. `https://admin.psycholexicon.app`). |
| `RATE_LIMIT_WINDOW_MS` | No | Rate-limit window in ms (default `900000` = 15m). |
| `RATE_LIMIT_MAX_PUBLIC` | No | Max public `/sync/*` requests per IP per window (default `300`). |
| `RATE_LIMIT_MAX_ADMIN` | No | Max admin API requests per IP per window (default `600`). |
| `VITE_API_BASE_URL` | Build | Public backend URL injected into the Admin Dashboard at build time (e.g. `https://sync.psycholexicon.app`). |

---

## 2. Database Migrations

The schema is defined in `backend/migrations/001_initial_schema.sql` and is automatically applied idempotently (`CREATE TABLE IF NOT EXISTS`) on backend startup.

For explicit PostgreSQL migration runs prior to zero-downtime deployment:
```bash
psql "$DATABASE_URL" -f backend/migrations/001_initial_schema.sql
```

---

## 3. Production Deployment Options

### Option A: Docker Compose (VPS / Self-Hosted)
```bash
cp .env.example .env
# Edit .env with strong JWT_SECRET, POSTGRES_PASSWORD, and CORS_ORIGINS
docker compose up -d --build
```
Services started:
- `postgres` (PostgreSQL 16 with persistent volume `pgdata`)
- `backend` (Node.js 20 Alpine, port `4000`, `/health` check)
- `admin-dashboard` (Nginx serving compiled Vite static bundle on port `8080`)

Place a TLS reverse proxy (Caddy or Nginx + Let's Encrypt) in front of `backend:4000` (`sync.psycholexicon.app`) and `admin-dashboard:8080` (`admin.psycholexicon.app`).

### Option B: Managed Cloud (Render / Railway / Fly.io)
1. **PostgreSQL**: Provision a managed PostgreSQL 16 instance and copy its internal `DATABASE_URL`.
2. **Backend Service**:
   - Root directory: `backend`
   - Build command: `npm ci && npm run build`
   - Start command: `npm start`
   - Health check path: `/health`
3. **Admin Dashboard (Static Site / Vercel / Cloudflare Pages)**:
   - Root directory: `admin-dashboard`
   - Build command: `npm ci && npm run build`
   - Publish directory: `dist`
   - Environment variable: `VITE_API_BASE_URL=https://<your-backend-domain>`

---

## 4. First-Time Administrator Bootstrap

Once the backend is live, create the initial `SUPER_ADMIN` account (this endpoint automatically locks itself permanently after the first user is created):

```bash
curl -X POST https://sync.psycholexicon.app/api/v1/auth/bootstrap \
  -H "Content-Type: application/json" \
  -d '{"name":"Primary Admin","email":"admin@psycholexicon.app","password":"REPLACE_WITH_STRONG_PASSWORD"}'
```

---

## 5. Database Backup Strategy

1. **Automated Daily Logical Backups (PostgreSQL)**:
   ```bash
   pg_dump "$DATABASE_URL" --format=custom --no-owner \
     --file="backup_$(date -u +%Y%m%d_%H%M%S).dump"
   ```
   Schedule via cron or managed database snapshots (retain 7 daily, 4 weekly, 12 monthly backups in encrypted off-site object storage such as S3/R2).
2. **Point-in-Time Recovery (PITR)**: Enable WAL archiving on managed PostgreSQL for 5-minute RPO.
3. **Immutable Release Safety**: Every published release snapshot (`content_releases`) is immutable and SHA-256 checksummed, so rolling back content never requires restoring the entire database.

---

## 6. Logging & Monitoring

- **Structured JSON Logs**: Every HTTP request logs `timestamp`, `method`, `path`, `status`, `durationMs`, and `ip` to stdout for ingestion by Datadog, Grafana Loki, or CloudWatch.
- **Health Endpoint**: Poll `GET /health` every 30s. Alert if non-200 or latency > 2s.
- **Sync Telemetry**: Monitor `GET /api/v1/sync/logs` and `GET /api/v1/audit-logs` from the Admin Dashboard for spike in `426` (app compatibility mismatches) or failed checksums.

---

## 7. Incident & Recovery Runbook

### Scenario 1: Bad Content Published to Android Users
1. Open Admin Dashboard -> **Rollback Management** (or call `POST /api/v1/rollback`).
2. Select the last known-good `target_release_id` and assign a new monotonically increasing semantic version (e.g. `1.0.5`).
3. Confirm rollback. All Android clients will detect the newer version on next sync, verify its SHA-256 checksum, and atomically swap back without losing revision history.

### Scenario 2: Database Corruption or Accidental Infrastructure Loss
1. Provision a clean PostgreSQL instance.
2. Restore the latest backup:
   ```bash
   pg_restore --clean --if-exists --no-owner -d "$DATABASE_URL" backup_latest.dump
   ```
3. Restart the backend container and verify `GET /health` and `GET /api/v1/sync/check`.

### Scenario 3: Suspected Compromised Admin Token
1. Rotate `JWT_SECRET` in environment variables and restart the backend (immediately invalidates all active JWT sessions).
2. Inspect `GET /api/v1/audit-logs` to review all administrative mutations.
