# Psycholexicon Sync — Architecture & Implementation Plan

## 1. System Overview

**Psycholexicon Sync** is an independent, centralized content management, validation, versioning, publishing, and incremental synchronization platform built for the Psycholexicon Android application and future clients.

```text
                       PSYCHOLEXICON SYNC
                               |
               Central Backend / REST API (/api/v1)
               [Express + TypeScript + Zod + JWT/RBAC]
                               |
                Relational Storage & Migrations
          [PostgreSQL (Prod) | SQLite / sql.js (Dev & CI)]
                               |
                 Content Validation Engine
           [ERROR / WARNING / INFO — Publish Gate]
                               |
              Immutable Versioning & Publishing
        [SHA-256 Manifests | Diffs | Safe Rollback]
                       /               \
                      /                 \
        Web Admin Dashboard         Android Sync Module
    [React + TypeScript + Tailwind] [Kotlin + Retrofit + Room + WorkManager]
```

## 2. Architecture Decision Records (ADRs)

### ADR-001: Dual-Dialect SQL Adapter (`pg` for Production PostgreSQL + `sql.js` for Dev/CI)
- **Context**: Prisma's post-install binary engine download fails in restricted/offline CI networks and adds native binary coupling.
- **Decision**: Implement a clean, parameterized `DatabaseAdapter` supporting **PostgreSQL (`pg`)** in production (`DATABASE_URL=postgresql://...`) and **in-process WASM SQLite (`sql.js`)** in local development and automated test suites, driven by explicit forward-only SQL migrations (`backend/migrations/`).
- **Benefits**: Zero native binary downloads, deterministic millisecond CI tests against a real relational database with foreign keys, and full PostgreSQL production compatibility.

### ADR-002: Immutable Release Snapshots & Non-Destructive Rollback
- **Decision**: Every publish creates an immutable `releases` row (`release_id`, `version`, `manifest_json`, `manifest_checksum`, `changed_resources_json`, `min_app_version`, `previous_version_id`) and stores per-resource SHA-256 snapshots in `release_resources`.
- **Rollback**: Rolling back to `v1.0.0` does **not** delete `v1.0.1` or overwrite history. Instead, it publishes a new immutable release (`v1.0.2`, `rollback_from_version = 'v1.0.0'`) containing the exact verified snapshot of `v1.0.0`, so Android clients naturally detect a newer version and converge safely.

### ADR-003: Atomic Staging & Existing User-Data Preservation on Android
- **Context**: The existing Psycholexicon Android app stores user progress, bookmarks, notes, and highlights in WebView `localStorage` (`pl_progress_v1`, `pl_notes_v1`, `pl_bookmarks_v1`, `pl_highlights_v1`).
- **Decision**: The independent `:psycholexicon-sync` Kotlin module stores synced content strictly inside its own Room database and `filesDir/psycholexicon_sync/{staging,active}` directories. It verifies every downloaded resource's SHA-256 checksum in `staging/` before performing an atomic directory swap and **never** touches WebView `localStorage` or user progress tables.

## 3. Core Data Models

1. **Curriculum Hierarchy**: `categories` → `stages` → `units` → `parts` → `lessons`
   - Permanent IDs (never mutated on update), `parent_id`, `display_order`, `status` (`draft | published | archived`), `content_version`, `created_at`, `updated_at`.
2. **Structured Lessons (`lessons` & `lesson_revisions`)**:
   - Strictly bound to `(category_id, stage_id, unit_id, part_id)`.
   - Stores the **16-section Psycholexicon reading framework** as structured JSON (`sections_json`) supporting headings, rich text, lists, tables, math expressions, terminology, examples, references, citations, and images.
   - Tracks `status` (`draft | in_review | published | archived`), `autosave_at`, and immutable `lesson_revisions`.
3. **Question Bank (`questions`)**:
   - Supports 7 types: `MCQ`, `MULTI_SELECT`, `TRUE_FALSE`, `MATCHING`, `FILL_BLANK`, `SCENARIO`, `APPLICATION`.
   - Bound to `(category_id, unit_id, part_id)` with `options_json`, `correct_answer_json`, `explanation`, `difficulty`, `topic_tags_json`, `source_reference`, `version`.
4. **Game Content Config (`game_configs`)**:
   - Maps `game_mode_id` (e.g., `cbt_clinical_quest`, `speed_recall`, `term_matching`, `case_study`) to allowed `category_ids`, `allowed_question_types`, `mapped_question_ids`, `difficulty_config`, `scoring_rules`, `min_app_version`, and `enabled`.
5. **Publishing, Versioning & Sync (`releases`, `release_resources`, `sync_logs`)**:
   - Tracks immutable releases, per-resource SHA-256 hashes, and device sync telemetry.
6. **Security & Governance (`users`, `audit_logs`, `system_settings`)**:
   - Roles: `SUPER_ADMIN`, `ADMIN`, `EDITOR`, `VIEWER`.
   - Scrypt password hashing (`crypto.scryptSync` + per-user random salt) + JWT bearer tokens.

## 4. API Surface (`/api/v1`)

| Prefix | Access | Purpose |
|---|---|---|
| `/api/v1/auth` | Public (login) / Auth (me, refresh) | Login, token verification, password rotation |
| `/api/v1/dashboard/stats` | Admin Auth | Real-time counts, validation errors, current version, recent syncs |
| `/api/v1/curriculum` | Admin Auth | Full tree, orphan detection, bulk import/export |
| `/api/v1/categories`, `/stages`, `/units`, `/parts` | Admin Auth | CRUD, reorder, archive, parent-child validation |
| `/api/v1/lessons` | Admin Auth | 16-section editor, autosave, revisions, preview |
| `/api/v1/questions` | Admin Auth | 7-type question bank CRUD, filter, paginate |
| `/api/v1/games` | Admin Auth | Game mode mapping, scoring, compatibility, enable/disable |
| `/api/v1/validation/run` | Admin Auth | Run full validation engine (`ERROR`, `WARNING`, `INFO`) |
| `/api/v1/publish`, `/versions`, `/versions/compare`, `/rollback` | Admin Auth (`ADMIN`/`SUPER_ADMIN`) | Immutable release publishing, diff comparison, rollback |
| `/api/v1/sync/check`, `/sync/manifest`, `/sync/download` | Public App API (rate-limited) | Version check, manifest delivery, incremental/full resource download with SHA-256 & Range support |
| `/api/v1/sync/logs`, `/users`, `/settings`, `/audit-logs` | Admin Auth | Monitoring, RBAC user management, system config, immutable audit trail |

## 5. Synchronization Protocol

1. **Check**: `GET /api/v1/sync/check?currentVersion=1.0.0&appVersion=2.4.0&deviceId=...`
   - Server checks `minAppVersion` compatibility and compares `currentVersion` against the latest active release.
2. **Manifest**: `GET /api/v1/sync/manifest?fromVersion=1.0.0&appVersion=2.4.0`
   - Returns `{ version, releaseId, checksum, syncMode: "incremental" | "full", resources: [{ key, type, version, sha256, sizeBytes }], deletedKeys: [...] }`.
3. **Download**: `GET /api/v1/sync/download?version=1.0.1&keys=lesson:p1,question:q2` (supports `Range` header for interrupted download resume & `If-None-Match` ETag to prevent duplicate downloads).
4. **Stage & Verify**: Client verifies SHA-256 of each downloaded payload and the aggregate manifest checksum in a staging directory.
5. **Atomic Swap**: Only if 100% of resources pass verification does the client atomically swap `staging` → `active` and update local Room `SyncStateEntity`.
