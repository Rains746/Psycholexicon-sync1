# Psycholexicon engineering and internal UI upgrade

## Scope and baseline

Branch: `upgrade/engineering-ui-20261219`. Baseline commit `45c87330bee17d228f5b8cded6c5057ff4bbec53`. The uploaded APK archive passed ZIP integrity verification; its curriculum, CBT bundle and Lucide assets were byte-identical to the repository. The HTML differed slightly (954,313 vs 955,206 bytes). Repository HTML is the baseline. Existing palette tokens, gradients, navigation markup, banner styling and curriculum bundles are retained. Assessment result text distinguishes passing from mastery; learning dashboard adds a next-lesson card. No new games or backend provider.

## Changes

- Android WebView: restrict navigation to the signed app document, hand HTTPS links to a browser, block mixed content and file-origin cross-file access. Remove unsigned executable OTA downloads and remote script fallbacks. Retain existing OTA file URL by replacing cached contents with assets from the installed APK. JSON content sync stays available. YouTube videos open externally rather than in a privileged WebView.
- Android session persistence: AES-GCM encryption with Android Keystore key, migrate remembered sessions from legacy localStorage on successful secure write; transient sessions are not persisted. The token is still accessible to trusted application JavaScript while in use. Web preview uses sessionStorage.
- Learning data: scope main learning records and trainer storage to the existing learner ID (or guest). Keep original unscoped keys as a recovery copy. First migration associates records with the active existing session; data ownership on a previously shared device cannot be determined automatically. No server-side deletion or migration.
- Remove Groq generation paths and clear obsolete API credentials on app startup. Preserve legacy cache data for recovery; only published sources appear in reading. Sanitize incoming article HTML; official bundle remains untouched.
- Internal UI: compact category cards, responsive lesson rows and analytics, reader table overflow, keyboard focus outlines, deterministic next accessible incomplete lesson, and explicit reading progress versus mastery. No navigation or theme token edits.
- Learning sync: correct base URI and backend response shape, serialize the queue, retain writes made while awaiting network, coalesce unsent progress updates, stop on failures, preserve completed and maximum scroll progress, restore server revision records and notes into the trainer store.
- Existing backend: reject learner-role JWTs in administrative auth, restrict JWT algorithms, avoid exposing server errors and query strings, use atomic progress upsert, require completed reading before mastery attempts, cap revision intervals. Existing schema and Render deployment are unchanged.
- Version bumped to 1.0.1/code 2; build configuration and package ID remain unchanged.

## Verification completed locally

- Backend: npm ci, typecheck, production TypeScript build, and 14 SQLite test cases including new authorization and concurrent-write regression coverage.
- Frontend: 5 Node regression tests for syntax, mirror, AI removal, account isolation, progress queue coalescing/concurrent writes and server hydration. Inline scripts parsed successfully.
- APK archive and assets comparison; git diff whitespace check.
- No visual/device runtime test: the available Chromium launcher points to a missing binary. No Android SDK/Gradle installed. The branch-only CI workflow requests an Android debug artifact and backend PostgreSQL tests without deployment.

## Required before production release

1. Review the branch and run UI screenshots across 320/390/480px, dark/light/sepia, top/bottom navigation, banners and TalkBack. Verify installed WebView CSP and local file URL migration on Android 24–34. Inspect signed upgrade using the same existing signing key; debug APK cannot be assumed to upgrade a differently signed installed APK.
2. Test account switching/guest migration on real data; community/avatar caches and legacy entitlement/payment controls require separate account isolation review, and the existing local cache backup is intentionally retained. Migrate unowned data with explicit user consent on shared devices. Verify safe rollback.
3. Verify Render environment (database persistence/backups, secrets, OAuth/email, rate limits, logs, deployment branch). No live Render admin access or production requests were used. Test PostgreSQL before deploy. Existing API tokens keep existing expiry; revocation/refresh rotation and verified server-scored question attempts remain future work.
4. Add durable transactional request idempotency for all mutating learning APIs; client queue IDs prevent lost concurrent writes, but ambiguous network failures can still duplicate a server-side attempt. Resolve permanent queue errors with a recoverable dead-letter UI and add full notes and arena reconciliation. Do not assume local storage is a fully durable database; migrate to Room/IndexedDB with versioned recovery after device testing. Existing client-side paid curriculum content is extractable from the APK and cannot be made confidential by UI gating.
5. Replace executable OTA with independently signed, schema-validated data-only release packages before re-enabling executable update workflow. Review all remaining HTML sinks and third-party asset provenance; CSP permits inline scripts due to legacy architecture.
6. Validate curriculum prerequisites and question-to-lesson mapping academically. No curriculum edits or new games were made.

No merge or deployment authorized by this change. CI builds artifacts only.
