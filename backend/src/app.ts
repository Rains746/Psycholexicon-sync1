import express from 'express';
import fs from 'fs';
import path from 'path';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { DatabaseAdapter } from './db/database';
import { env } from './config/env';
import { errorHandler, structuredLogger } from './middleware/auth';
import { createAuthRouter } from './routes/auth';
import { createLearnerAuthRouter } from './routes/learnerAuth';
import { createLearningEngineRouter } from './routes/learningEngine';
import { createAdminLearnersRouter } from './routes/adminLearners';
import { createCommunityRouter } from './routes/community';
import { createAdminCommunityRouter } from './routes/adminCommunity';
import { createCurriculumRouter } from './routes/curriculum';
import { createContentRouter } from './routes/content';
import { createPublicBlogRouter, createAdminBlogRouter } from './routes/blog';
import { createSyncAndPublishRouter } from './routes/syncAndPublish';

export function createApp(db: DatabaseAdapter): express.Express {
  const app = express();

  app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));

  const learnerCors = cors({
    origin: '*',
    credentials: false,
    methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
  });
  const adminCors = cors({ origin: env.corsOrigins, credentials: true });

  // Public learner & community endpoints use Bearer JWTs (no cookies) and must accept Android WebView origins (null, file://, appassets).
  app.options('/api/v1/learner/*', learnerCors);
  app.use('/api/v1/learner', learnerCors);
  app.options('/api/v1/community/*', learnerCors);
  app.use('/api/v1/community', learnerCors);
  app.options('/api/v1/blog/*', learnerCors);
  app.use('/api/v1/blog', learnerCors);
  app.use((req, res, next) => {
    if (req.path.startsWith('/api/v1/learner') || req.path.startsWith('/api/v1/community') || req.path.startsWith('/api/v1/blog')) return next();
    return adminCors(req, res, next);
  });

  app.use(express.json({ limit: '5mb' }));
  app.use(structuredLogger);

  if (env.nodeEnv !== 'test') {
    app.use('/api/v1/sync', rateLimit({ windowMs: env.rateLimitWindowMs, max: env.rateLimitMaxPublic, standardHeaders: true, legacyHeaders: false }));
    app.use('/api/v1/learner', rateLimit({ windowMs: env.rateLimitWindowMs, max: 60, standardHeaders: true, legacyHeaders: false }));
    app.use('/api/v1/community', rateLimit({ windowMs: env.rateLimitWindowMs, max: 180, standardHeaders: true, legacyHeaders: false }));
    app.use('/api/v1', rateLimit({ windowMs: env.rateLimitWindowMs, max: env.rateLimitMaxAdmin, standardHeaders: true, legacyHeaders: false }));
  }

  app.get('/health', (_req, res) => {
    res.json({ status: 'ok', service: 'psycholexicon-sync', dialect: db.dialect, timestamp: new Date().toISOString() });
  });

  app.get('/download/psycholexicon.apk', (_req, res) => {
    const redirectUrl = (process.env.APK_DOWNLOAD_URL || '').trim();
    if (redirectUrl) {
      res.redirect(302, redirectUrl);
      return;
    }
    const localApk = path.resolve(process.cwd(), 'public', 'psycholexicon.apk');
    if (fs.existsSync(localApk)) {
      res.download(localApk, 'Psycholexicon.apk');
      return;
    }
    res.status(404).json({ error: 'APK download not configured yet. Set APK_DOWNLOAD_URL in Render environment variables or place psycholexicon.apk in backend/public/.' });
  });

  app.use('/api/v1/auth', createAuthRouter(db));
  app.use('/api/v1/learner/learning', createLearningEngineRouter(db));
  app.use('/api/v1/learner', createLearnerAuthRouter(db));
  app.use('/api/v1/community', createCommunityRouter(db));
  app.use('/api/v1/admin/learners', createAdminLearnersRouter(db));
  app.use('/api/v1/admin/community', createAdminCommunityRouter(db));
  app.use('/api/v1/blog', createPublicBlogRouter(db));
  app.use('/api/v1/admin/blog', createAdminBlogRouter(db));
  app.use('/api/v1', createSyncAndPublishRouter(db));
  app.use('/api/v1', createCurriculumRouter(db));
  app.use('/api/v1', createContentRouter(db));

  app.use((_req, res) => {
    res.status(404).json({ error: 'Endpoint not found' });
  });

  app.use(errorHandler);
  return app;
}
