import { Router } from 'express';
import { DatabaseAdapter } from '../db/database';
import { AuthedRequest, recordAudit, requireAuth, requireRole } from '../middleware/auth';
import { validateAllContent } from '../services/validationEngine';
import { compareReleases, publishRelease, rollbackRelease } from '../services/publishEngine';
import { publishToGitHubOta } from '../services/githubOtaPublisher';
import { checkForUpdate, getDownloadPayload, getSyncManifest } from '../services/syncEngine';
import { sha256 } from '../utils/crypto';

export function createSyncAndPublishRouter(db: DatabaseAdapter): Router {
  const router = Router();

  // ---------------- PUBLIC ANDROID SYNC ENDPOINTS ----------------
  router.get('/sync/check', async (req, res, next) => {
    try {
      const result = await checkForUpdate(db, {
        currentVersion: req.query.currentVersion as string | undefined,
        appVersion: req.query.appVersion as string | undefined,
        deviceId: (req.headers['x-device-id'] as string) || (req.query.deviceId as string | undefined),
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.get('/sync/manifest', async (req, res, next) => {
    try {
      const manifest = await getSyncManifest(db, {
        fromVersion: req.query.fromVersion as string | undefined,
        appVersion: req.query.appVersion as string | undefined,
        deviceId: (req.headers['x-device-id'] as string) || (req.query.deviceId as string | undefined),
      });
      res.json(manifest);
    } catch (err) {
      next(err);
    }
  });

  router.get('/sync/download', async (req, res, next) => {
    try {
      const keysParam = req.query.keys as string | undefined;
      const keys = keysParam ? keysParam.split(',').map((s) => s.trim()).filter(Boolean) : undefined;
      const { serialized, etag } = await getDownloadPayload(db, {
        version: req.query.version as string | undefined,
        keys,
        deviceId: (req.headers['x-device-id'] as string) || (req.query.deviceId as string | undefined),
        appVersion: req.query.appVersion as string | undefined,
      });

      // Duplicate-download prevention via ETag
      if (req.headers['if-none-match'] === etag) {
        res.status(304).end();
        return;
      }

      const payloadHash = sha256(serialized);
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('ETag', etag);
      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('X-Content-SHA256', payloadHash);

      // Resumable interrupted download support via HTTP Range header
      const rangeHeader = req.headers.range;
      if (rangeHeader && /^bytes=\d*-\d*$/.test(rangeHeader)) {
        const [startStr, endStr] = rangeHeader.replace('bytes=', '').split('-');
        const start = startStr ? parseInt(startStr, 10) : 0;
        const end = endStr ? Math.min(parseInt(endStr, 10), serialized.length - 1) : serialized.length - 1;
        if (start > end || start >= serialized.length) {
          res.status(416).setHeader('Content-Range', `bytes */${serialized.length}`).end();
          return;
        }
        const chunk = serialized.subarray(start, end + 1);
        res.status(206);
        res.setHeader('Content-Type', 'application/octet-stream');
        res.setHeader('Content-Range', `bytes ${start}-${end}/${serialized.length}`);
        res.setHeader('Content-Length', String(chunk.length));
        res.send(chunk);
        return;
      }

      res.setHeader('Content-Length', String(serialized.length));
      res.send(serialized);
    } catch (err) {
      next(err);
    }
  });

  // ---------------- ADMIN VALIDATION, PUBLISHING, VERSIONS & ROLLBACK ----------------
  router.get('/validation/run', requireAuth, async (_req, res, next) => {
    try {
      const report = await validateAllContent(db);
      res.json(report);
    } catch (err) {
      next(err);
    }
  });

  router.get('/versions', requireAuth, async (_req, res, next) => {
    try {
      const rows = await db.all<{ manifest_json: string; changed_resources_json: string; is_active: number; [k: string]: unknown }>(
        'SELECT * FROM releases ORDER BY published_at DESC'
      );
      res.json({
        versions: rows.map((r) => ({
          ...r,
          is_active: Boolean(r.is_active),
          manifest: JSON.parse(r.manifest_json),
          changed_resources: JSON.parse(r.changed_resources_json),
        })),
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/versions/compare', requireAuth, async (req, res, next) => {
    try {
      const from = req.query.from as string;
      const to = req.query.to as string;
      if (!from || !to) {
        res.status(400).json({ error: 'Both "from" and "to" version query parameters are required.' });
        return;
      }
      const diff = await compareReleases(db, from, to);
      res.json(diff);
    } catch (err) {
      next(err);
    }
  });

  router.post('/publish', requireAuth, requireRole('SUPER_ADMIN', 'ADMIN'), async (req: AuthedRequest, res, next) => {
    try {
      const result = await publishRelease(db, req.user!, {
        version: req.body?.version,
        minAppVersion: req.body?.minAppVersion,
        releaseNotes: req.body?.releaseNotes,
      });
      res.status(201).json(result);
    } catch (err) {
      const e = err as Error & { status?: number; report?: unknown };
      if (e.status === 422 && e.report) {
        res.status(422).json({ error: e.message, report: e.report });
        return;
      }
      next(err);
    }
  });

  router.post('/publish/github-ota', requireAuth, requireRole('SUPER_ADMIN', 'ADMIN'), async (req: AuthedRequest, res, next) => {
    try {
      const result = await publishToGitHubOta(db, req.user!, {
        announcement: req.body?.announcement,
        repo: req.body?.repo,
        branch: req.body?.branch,
        filePath: req.body?.filePath,
      });
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post('/rollback', requireAuth, requireRole('SUPER_ADMIN', 'ADMIN'), async (req: AuthedRequest, res, next) => {
    try {
      const targetVersion = req.body?.targetVersion as string;
      if (!targetVersion) {
        res.status(400).json({ error: 'targetVersion is required.' });
        return;
      }
      const result = await rollbackRelease(db, targetVersion, req.user!, req.body?.notes || '');
      res.status(201).json(result);
    } catch (err) {
      next(err);
    }
  });

  // ---------------- MONITORING, DASHBOARD STATS, SETTINGS & AUDIT LOGS ----------------
  router.get('/sync/logs', requireAuth, async (_req, res, next) => {
    try {
      const logs = await db.all('SELECT * FROM sync_logs ORDER BY created_at DESC LIMIT 100');
      res.json({ logs });
    } catch (err) {
      next(err);
    }
  });

  router.get('/audit-logs', requireAuth, requireRole('SUPER_ADMIN', 'ADMIN'), async (_req, res, next) => {
    try {
      const logs = await db.all<{ details_json: string; [k: string]: unknown }>('SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 150');
      res.json({ logs: logs.map((l) => ({ ...l, details: JSON.parse(l.details_json) })) });
    } catch (err) {
      next(err);
    }
  });

  router.get('/settings', requireAuth, async (_req, res, next) => {
    try {
      const rows = await db.all<{ key: string; value_json: string; updated_at: string }>('SELECT * FROM system_settings');
      const settings: Record<string, unknown> = {};
      for (const r of rows) settings[r.key] = JSON.parse(r.value_json);
      res.json({ settings });
    } catch (err) {
      next(err);
    }
  });

  router.put('/settings', requireAuth, requireRole('SUPER_ADMIN', 'ADMIN'), async (req: AuthedRequest, res, next) => {
    try {
      const entries = Object.entries(req.body || {});
      const now = new Date().toISOString();
      for (const [k, v] of entries) {
        const exists = await db.get('SELECT key FROM system_settings WHERE key = ?', [k]);
        if (exists) {
          await db.run('UPDATE system_settings SET value_json = ?, updated_at = ? WHERE key = ?', [JSON.stringify(v), now, k]);
        } else {
          await db.run('INSERT INTO system_settings (key, value_json, updated_at) VALUES (?, ?, ?)', [k, JSON.stringify(v), now]);
        }
      }
      await recordAudit(db, req.user, 'UPDATE_SETTINGS', 'settings', 'global', { keys: entries.map(([k]) => k) });
      res.json({ updated: entries.length, updatedAt: now });
    } catch (err) {
      next(err);
    }
  });

  router.get('/dashboard/stats', requireAuth, async (_req, res, next) => {
    try {
      const count = async (sql: string, p: unknown[] = []) => Number((await db.get<{ cnt: number }>(sql, p))?.cnt || 0);
      const [
        totalCategories,
        totalStages,
        totalUnits,
        totalParts,
        totalLessons,
        totalQuestions,
        publishedLessons,
        draftLessons,
        publishedQuestions,
        draftQuestions,
        validation,
        activeRelease,
        recentSyncs,
      ] = await Promise.all([
        count("SELECT COUNT(*) as cnt FROM categories WHERE status != 'archived'"),
        count("SELECT COUNT(*) as cnt FROM stages WHERE status != 'archived'"),
        count("SELECT COUNT(*) as cnt FROM units WHERE status != 'archived'"),
        count("SELECT COUNT(*) as cnt FROM parts WHERE status != 'archived'"),
        count("SELECT COUNT(*) as cnt FROM lessons WHERE status != 'archived'"),
        count("SELECT COUNT(*) as cnt FROM questions WHERE status != 'archived'"),
        count("SELECT COUNT(*) as cnt FROM lessons WHERE status = 'published'"),
        count("SELECT COUNT(*) as cnt FROM lessons WHERE status IN ('draft', 'in_review')"),
        count("SELECT COUNT(*) as cnt FROM questions WHERE status = 'published'"),
        count("SELECT COUNT(*) as cnt FROM questions WHERE status = 'draft'"),
        validateAllContent(db),
        db.get<{ version: string; published_at: string; checksum: string }>('SELECT version, published_at, checksum FROM releases WHERE is_active = 1 LIMIT 1'),
        db.all('SELECT * FROM sync_logs ORDER BY created_at DESC LIMIT 10'),
      ]);

      res.json({
        totalCategories,
        totalStages,
        totalUnits,
        totalParts,
        totalLessons,
        totalQuestions,
        publishedContent: publishedLessons + publishedQuestions,
        draftContent: draftLessons + draftQuestions,
        pendingUpdates: draftLessons + draftQuestions,
        validationErrors: validation.summary.errors,
        validationWarnings: validation.summary.warnings,
        currentPublishedVersion: activeRelease?.version || null,
        currentPublishedAt: activeRelease?.published_at || null,
        recentSyncActivity: recentSyncs,
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
