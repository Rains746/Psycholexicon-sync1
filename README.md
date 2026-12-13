# Psycholexicon Sync

Independent, production-ready centralized content synchronization platform for the **Psycholexicon** Android application.

Psycholexicon Sync manages, validates, versions, publishes, rolls back, and incrementally synchronizes hierarchical curriculum trees, 16-section psychology lessons, a 7-type question bank, and game-mode content configurations without modifying or depending on existing Psycholexicon Android or OTA repositories.

---

## Repository Structure

```text
Psycholexicon-sync1/
├── backend/                   # Node.js + TypeScript + Express REST API, Validation, Publishing & Sync Engine
│   ├── migrations/            # SQL schema (PostgreSQL + SQLite compatible)
│   ├── src/
│   │   ├── config/            # Environment configuration
│   │   ├── db/                # Dual-dialect DatabaseAdapter (PostgreSQL via pg / SQLite via sql.js)
│   │   ├── middleware/        # JWT auth, RBAC, structured logging, error handler
│   │   ├── routes/            # /api/v1/auth, curriculum, content, sync, publish, rollback, admin
│   │   ├── services/          # validationEngine, publishEngine, syncEngine
│   │   └── tests/             # End-to-end Vitest + Supertest integration suite
│   └── Dockerfile
├── admin-dashboard/           # React 18 + TypeScript + Vite + Tailwind CSS Admin Dashboard (17 sections)
│   ├── src/
│   │   ├── api/               # Typed REST API client
│   │   └── App.tsx            # Complete 17-section responsive administrative interface
│   └── Dockerfile
├── android-sync-module/       # Standalone Kotlin Android library module (Retrofit + Room + WorkManager)
│   ├── build.gradle.kts
│   ├── INTEGRATION.md         # Non-invasive integration guide preserving existing WebView user data
│   └── src/main/java/com/psycholexicon/sync/
├── docs/
│   ├── ARCHITECTURE.md        # System architecture, ADRs, data models, and sync protocol
│   ├── OPENAPI.yaml           # OpenAPI 3.1 specification for all /api/v1/* endpoints
│   └── DEPLOYMENT.md          # Production deployment, backup, monitoring, and recovery guide
├── .github/workflows/ci.yml   # Automated CI for backend tests/build and dashboard build
├── docker-compose.yml         # Full-stack PostgreSQL + Backend + Admin Dashboard deployment
└── .env.example               # Safe environment variable template
```

---

## Quick Start (Local Development)

### Prerequisites
- Node.js 18+ (Node 20 LTS recommended)
- npm 9+
- Optional for production DB: PostgreSQL 16 (omit `DATABASE_URL` to run locally on zero-config embedded SQLite via `sql.js`)

### 1. Start the Backend API
```bash
cd backend
npm install
cp ../.env.example .env
npm run dev
```
The backend listens on `http://localhost:4000` (health check: `GET /health`).

### 2. Start the Admin Dashboard
```bash
cd admin-dashboard
npm install
npm run dev
```
Open `http://localhost:5173`. On first launch, use the **Initial Super Admin Bootstrap** form (`POST /api/v1/auth/bootstrap`) to create your first `SUPER_ADMIN` account.

### 3. Run Automated Tests & Builds
```bash
# Backend typecheck, build, and end-to-end integration tests
cd backend
npm run typecheck
npm run build
npm test

# Admin Dashboard typecheck and production bundle
cd ../admin-dashboard
npm run typecheck
npm run build
```

---

## Key Capabilities

- **Hierarchical Curriculum Management**: `Category -> Stage -> Unit -> Part -> Lesson` with immutable IDs, duplicate prevention, parent-child validation, orphan detection, reordering, soft archiving, and bulk JSON import/export.
- **16-Section Structured Lesson Editor**: Supports the full Psycholexicon 16-section reading framework with autosave, drafts, live preview, revision history, citations, references, images, and strict publish validation.
- **Centralized Question Bank (7 Types)**: `mcq`, `multiple_select`, `true_false`, `matching`, `fill_in_the_blank`, `scenario`, and `application` with answer-key validation, explanations, difficulty levels, and curriculum mappings.
- **Game Content Configuration**: Maps verified questions and curriculum topics to game modes, enforces compatibility with `min_app_version`, blocks irrelevant/mismatched question mappings, and allows per-mode enable/disable toggles.
- **Dedicated Validation Engine**: Produces `Error`, `Warning`, and `Information` reports across all entities and hard-blocks publishing when critical errors exist.
- **Immutable Versioning, Diff & Non-Destructive Rollback**: Every published release has an immutable snapshot, manifest, and SHA-256 checksum; rolling back creates a new monotonic version restoring the target snapshot without erasing history.
- **Reliable Synchronization Engine**:
  - `GET /api/v1/sync/check` (app version compatibility enforcement with HTTP `426` when incompatible)
  - `GET /api/v1/sync/manifest` (full or incremental delta manifest with per-resource SHA-256 hashes)
  - `GET /api/v1/sync/download` (SHA-256 verification headers, `ETag` / `304 Not Modified` duplicate prevention, `Range` / `206 Partial Content` interrupted download recovery)
- **Independent Android Sync Module (`android-sync-module/`)**: Kotlin module using Retrofit, Room (`@Transaction` atomic swap), and WorkManager that preserves existing Psycholexicon WebView `localStorage` keys (`pl_progress_v1`, `pl_bookmarks_v1`, `pl_notes_v1`, `pl_highlights_v1`, `pl_cbt_saved_run_v1`). See `android-sync-module/INTEGRATION.md`.

---

## Production Deployment

See [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) for Docker Compose, managed cloud deployment (Render/Railway/Fly.io), PostgreSQL migrations, automated backup/restore, monitoring, and incident recovery procedures.
