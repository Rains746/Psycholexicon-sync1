import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { DatabaseAdapter } from '../db/database';
import { requireAuth, requireRole } from '../middleware/auth';
import { newId } from '../utils/crypto';

const broadcastSchema = z.object({
  title: z.string().trim().min(2).max(120),
  body: z.string().trim().min(2).max(600),
});

const ticketStatusSchema = z.object({
  status: z.enum(['OPEN', 'RESOLVED']),
});

export function createAdminCommunityRouter(db: DatabaseAdapter): Router {
  const router = Router();
  router.use(requireAuth, requireRole('SUPER_ADMIN', 'ADMIN'));

  // Broadcast a real notification to all learners (replaces old Announcements)
  router.post('/notifications/broadcast', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = broadcastSchema.safeParse(req.body);
      if (!parsed.success) { res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid notification' }); return; }
      const id = newId('bcast');
      const now = new Date().toISOString();
      await db.run(
        `INSERT INTO learner_notifications (id, recipient_id, type, title, body, actor_name, ref_id, is_read, created_at)
         VALUES (?, NULL, 'broadcast', ?, ?, 'Psycholexicon Official', NULL, 0, ?)`,
        [id, parsed.data.title, parsed.data.body, now]
      );
      res.status(201).json({ notification: { id, title: parsed.data.title, body: parsed.data.body, createdAt: now } });
    } catch (err) {
      next(err);
    }
  });

  router.get('/notifications/broadcasts', async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const rows = await db.all<any>(
        `SELECT id, title, body, created_at FROM learner_notifications WHERE recipient_id IS NULL ORDER BY created_at DESC LIMIT 30`
      );
      res.json({ broadcasts: rows });
    } catch (err) {
      next(err);
    }
  });

  // List & resolve real Support Tickets / Lesson Reports
  router.get('/support', async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const rows = await db.all<any>(`SELECT * FROM support_tickets ORDER BY created_at DESC LIMIT 100`);
      res.json({ tickets: rows });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/support/:id', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = ticketStatusSchema.safeParse(req.body);
      if (!parsed.success) { res.status(400).json({ error: 'Invalid status' }); return; }
      await db.run(`UPDATE support_tickets SET status = ? WHERE id = ?`, [parsed.data.status, req.params.id]);
      res.json({ ok: true, status: parsed.data.status });
    } catch (err) {
      next(err);
    }
  });

  // Moderate Community Posts
  router.get('/posts', async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const rows = await db.all<any>(`SELECT * FROM community_posts ORDER BY created_at DESC LIMIT 80`);
      res.json({ posts: rows });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/posts/:id', async (req: Request, res: Response, next: NextFunction) => {
    try {
      await db.run(`DELETE FROM community_post_comments WHERE post_id = ?`, [req.params.id]);
      await db.run(`DELETE FROM community_post_likes WHERE post_id = ?`, [req.params.id]);
      await db.run(`DELETE FROM community_poll_votes WHERE post_id = ?`, [req.params.id]);
      await db.run(`DELETE FROM community_post_reports WHERE post_id = ?`, [req.params.id]);
      await db.run(`DELETE FROM community_posts WHERE id = ?`, [req.params.id]);
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
