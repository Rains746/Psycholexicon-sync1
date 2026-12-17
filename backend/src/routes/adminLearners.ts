import { Router } from 'express';
import { z } from 'zod';
import { DatabaseAdapter } from '../db/database';
import { requireAuth, requireRole } from '../middleware/auth';

interface LearnerRow {
  id: string;
  email: string;
  full_name: string;
  auth_provider: string;
  email_verified: number;
  plan: string;
  created_at: string;
  updated_at: string;
}

const adminPlanSchema = z.object({
  plan: z.enum(['free_trial', 'upgrade_selected', 'premium']),
});

const grantByEmailSchema = z.object({
  email: z.string().trim().email().max(160),
  plan: z.enum(['free_trial', 'upgrade_selected', 'premium']),
});

function toAdminLearner(row: LearnerRow) {
  return {
    id: row.id,
    email: row.email,
    fullName: row.full_name,
    provider: row.auth_provider,
    emailVerified: Boolean(row.email_verified),
    plan: row.plan,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function createAdminLearnersRouter(db: DatabaseAdapter): Router {
  const router = Router();
  router.use(requireAuth, requireRole('SUPER_ADMIN', 'ADMIN'));

  // List registered learners with optional search query (?q=)
  router.get('/', async (req, res, next) => {
    try {
      const q = String(req.query.q || '').trim().toLowerCase();
      let rows: LearnerRow[];
      if (q) {
        const like = `%${q}%`;
        rows = await db.all<LearnerRow>(
          `SELECT id, email, full_name, auth_provider, email_verified, plan, created_at, updated_at
           FROM learners
           WHERE LOWER(email) LIKE ? OR LOWER(full_name) LIKE ?
           ORDER BY created_at DESC LIMIT 200`,
          [like, like]
        );
      } else {
        rows = await db.all<LearnerRow>(
          `SELECT id, email, full_name, auth_provider, email_verified, plan, created_at, updated_at
           FROM learners
           ORDER BY created_at DESC LIMIT 200`
        );
      }
      res.json({ learners: rows.map(toAdminLearner) });
    } catch (err) {
      next(err);
    }
  });

  // Update a learner's plan by ID (free_trial | upgrade_selected | premium)
  router.patch('/:id/plan', async (req, res, next) => {
    try {
      const parsed = adminPlanSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid plan. Use free_trial, upgrade_selected, or premium.' });
        return;
      }
      const existing = await db.get<LearnerRow>('SELECT id FROM learners WHERE id = ?', [req.params.id]);
      if (!existing) {
        res.status(404).json({ error: 'Learner account not found.' });
        return;
      }
      const now = new Date().toISOString();
      await db.run('UPDATE learners SET plan = ?, updated_at = ? WHERE id = ?', [parsed.data.plan, now, req.params.id]);
      const updated = await db.get<LearnerRow>(
        'SELECT id, email, full_name, auth_provider, email_verified, plan, created_at, updated_at FROM learners WHERE id = ?',
        [req.params.id]
      );
      res.json({ ok: true, learner: toAdminLearner(updated!) });
    } catch (err) {
      next(err);
    }
  });

  // Quick update by email address
  router.post('/plan-by-email', async (req, res, next) => {
    try {
      const parsed = grantByEmailSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Valid email and plan are required.' });
        return;
      }
      const email = parsed.data.email.toLowerCase();
      const existing = await db.get<LearnerRow>('SELECT id FROM learners WHERE email = ?', [email]);
      if (!existing) {
        res.status(404).json({ error: 'No learner found with that email yet. Ask them to sign up in the app first.' });
        return;
      }
      const now = new Date().toISOString();
      await db.run('UPDATE learners SET plan = ?, updated_at = ? WHERE id = ?', [parsed.data.plan, now, existing.id]);
      const updated = await db.get<LearnerRow>(
        'SELECT id, email, full_name, auth_provider, email_verified, plan, created_at, updated_at FROM learners WHERE id = ?',
        [existing.id]
      );
      res.json({ ok: true, learner: toAdminLearner(updated!) });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
