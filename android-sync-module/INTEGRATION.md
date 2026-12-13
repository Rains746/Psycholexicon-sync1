# Android Integration Guide (`:psycholexicon-sync`)

## Compatibility & User-Data Preservation

Before integrating into `Rains746/psycholexicon_andr`, we inspected the existing Android WebView storage schema:
- User progress: `localStorage["pl_progress_v1"]`
- Bookmarks: `localStorage["pl_bookmarks_v1"]`
- Notes: `localStorage["pl_notes_v1"]`
- Highlights: `localStorage["pl_highlights_v1"]`
- CBT saved runs: `localStorage["pl_cbt_saved_run_v1"]`

The `:psycholexicon-sync` module stores synced curriculum, lessons, questions, and game configs inside its own isolated Room database (`psycholexicon_sync.db`) and `filesDir/psycholexicon_sync/staging/`. It **never** clears or modifies WebView `localStorage`, preserving 100% of existing user data.

## Integration Steps (When Approved)

1. Copy `android-sync-module/` into your Android project as `:psycholexicon-sync` and add `include(":psycholexicon-sync")` in `settings.gradle.kts`.
2. Add `implementation(project(":psycholexicon-sync"))` in `app/build.gradle.kts`.
3. Schedule background sync in `MainActivity.onCreate()`:
   ```kotlin
   PsycholexiconSyncWorker.schedulePeriodic(
       context = this,
       baseUrl = BuildConfig.SYNC_API_BASE_URL,
       appVersion = BuildConfig.VERSION_NAME
   )
   ```
4. Expose `SyncEngine.getOfflineLessonJson(lessonId)` through a read-only `@JavascriptInterface` bridge method so the WebView reads verified offline lessons directly from Room.
