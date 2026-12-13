import { Router } from 'express';
import { z } from 'zod';
import { DatabaseAdapter } from '../db/database';
import { AuthedRequest, recordAudit, requireAuth, requireRole, signToken, UserRole } from '../middleware/auth';
import { hashPassword, newId, verifyPassword } from '../utils/crypto';

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8),
});

const createUserSchema = z.object({
  email: z.string().email(),
  name: z.string().min(2).max(100),
  password: z.string().min(8),
  role: z.enum(['SUPER_ADMIN', 'ADMIN', 'EDITOR', 'VIEWER']),
});

export function createAuthRouter(db: DatabaseAdapter): Router {
  const router = Router();

  // Bootstrap first SUPER_ADMIN only when zero users exist
  router.post('/bootstrap', async (req, res, next) => {
    try {
      const countRow = await db.get<{ cnt: number }>('SELECT COUNT(*) as cnt FROM users');
      if (Number(countRow?.cnt || 0) > 0) {
        res.status(409).json({ error: 'Platform already initialized.' });
        return;
      }
      const parsed = createUserSchema.safeParse({ ...req.body, role: 'SUPER_ADMIN' });
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid bootstrap payload', details: parsed.error.flatten() });
        return;
      }
      const { hash, salt } = hashPassword(parsed.data.password);
      const id = newId('usr');
      const now = new Date().toISOString();
      await db.run(
        `INSERT INTO users (id, email, name, role, password_hash, password_salt, active, created_at, updated_at)
         VALUES (?, ?, ?, 'SUPER_ADMIN', ?, ?, 1, ?, ?)`,
        [id, parsed.data.email.toLowerCase(), parsed.data.name, hash, salt, now, now]
      );
      const user = { id, email: parsed.data.email.toLowerCase(), name: parsed.data.name, role: 'SUPER_ADMIN' as UserRole };
      await recordAudit(db, user, 'BOOTSTRAP_SUPER_ADMIN', 'user', id);
      res.status(201).json({ user, token: signToken(user) });
    } catch (err) {
      next(err);
    }
  });

  router.post('/login', async (req, res, next) => {
    try {
      const parsed = loginSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Valid email and password (min 8 chars) required.' });
        return;
      }
      const row = await db.get<{
        id: string; email: string; name: string; role: UserRole; password_hash: string; password_salt: string; active: number;
      }>('SELECT * FROM users WHERE email = ?', [parsed.data.email.toLowerCase()]);

      if (!row || !row.active || !verifyPassword(parsed.data.password, row.password_hash, row.password_salt)) {
        res.status(401).json({ error: 'Invalid credentials' });
        return;
      }
      const user = { id: row.id, email: row.email, name: row.name, role: row.role };
      await recordAudit(db, user, 'AUTH_LOGIN', 'user', user.id);
      res.json({ user, token: signToken(user) });
    } catch (err) {
      next(err);
    }
  });

  router.get('/me', requireAuth, (req: AuthedRequest, res) => {
    res.json({ user: req.user });
  });

  router.get('/users', requireAuth, requireRole('SUPER_ADMIN', 'ADMIN'), async (_req, res, next) => {
    try {
      const users = await db.all('SELECT id, email, name, role, active, created_at, updated_at FROM users ORDER BY created_at DESC');
      res.json({ users });
    } catch (err) {
      next(err);
    }
  });

  router.post('/users', requireAuth, requireRole('SUPER_ADMIN', 'ADMIN'), async (req: AuthedRequest, res, next) => {
    try {
      const parsed = createUserSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid user payload', details: parsed.error.flatten() });
        return;
      }
      const email = parsed.data.email.toLowerCase();
      const exists = await db.get('SELECT id FROM users WHERE email = ?', [email]);
      if (exists) {
        res.status(409).json({ error: 'Email already exists' });
        return;
      }
      const { hash, salt } = hashPassword(parsed.data.password);
      const id = newId('usr');
      const now = new Date().toISOString();
      await db.run(
        `INSERT INTO users (id, email, name, role, password_hash, password_salt, active, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`,
        [id, email, parsed.data.name, parsed.data.role, hash, salt, now, now]
      );
      await recordAudit(db, req.user, 'CREATE_USER', 'user', id, { email, role: parsed.data.role });
      res.status(201).json({ id, email, name: parsed.data.name, role: parsed.data.role });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
