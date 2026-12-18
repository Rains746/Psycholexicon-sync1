import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { DatabaseAdapter } from '../db/database';
import { requireAuth, requireRole } from '../middleware/auth';
import { newId } from '../utils/crypto';

async function ensureBlogTable(db: DatabaseAdapter): Promise<void> {
  await db.exec(`
    CREATE TABLE IF NOT EXISTS blog_posts (
      id TEXT PRIMARY KEY,
      slug TEXT NOT NULL UNIQUE,
      title TEXT NOT NULL,
      summary TEXT NOT NULL DEFAULT '',
      content TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'General Psychology',
      cover_url TEXT,
      is_published INTEGER NOT NULL DEFAULT 1,
      published_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `);
  await db.exec(`CREATE INDEX IF NOT EXISTS idx_blog_posts_pub_date ON blog_posts (is_published, published_at)`);
}

function slugify(input: string): string {
  return input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 72) || 'post';
}

const blogPostSchema = z.object({
  id: z.string().trim().min(1).optional(),
  title: z.string().trim().min(3).max(160),
  slug: z.string().trim().max(90).optional(),
  summary: z.string().trim().max(320).optional().default(''),
  content: z.string().trim().min(10).max(50000),
  category: z.string().trim().min(2).max(80).optional().default('General Psychology'),
  coverUrl: z.string().trim().max(500).optional().or(z.literal('')),
  isPublished: z.boolean().optional().default(true),
});

export function createPublicBlogRouter(db: DatabaseAdapter): Router {
  const router = Router();
  const ready = ensureBlogTable(db);

  router.use(async (_req, _res, next) => {
    try { await ready; next(); } catch (err) { next(err); }
  });

  // List published blog posts (newest first)
  router.get('/', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 20));
      const rows = await db.all<any>(
        `SELECT id, slug, title, summary, category, cover_url, published_at, updated_at
         FROM blog_posts
         WHERE is_published = 1
         ORDER BY published_at DESC
         LIMIT ?`,
        [limit]
      );
      res.json({
        posts: rows.map((r) => ({
          id: r.id,
          slug: r.slug,
          title: r.title,
          summary: r.summary || '',
          category: r.category || 'General Psychology',
          coverUrl: r.cover_url || '',
          publishedAt: r.published_at,
          updatedAt: r.updated_at,
        })),
      });
    } catch (err) {
      next(err);
    }
  });

  // Read single published post by slug
  router.get('/:slug', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const slug = String(req.params.slug || '').trim().toLowerCase();
      const r = await db.get<any>(
        `SELECT id, slug, title, summary, content, category, cover_url, published_at, updated_at
         FROM blog_posts
         WHERE LOWER(slug) = ? AND is_published = 1`,
        [slug]
      );
      if (!r) {
        res.status(404).json({ error: 'Blog post not found' });
        return;
      }
      res.json({
        post: {
          id: r.id,
          slug: r.slug,
          title: r.title,
          summary: r.summary || '',
          content: r.content,
          category: r.category || 'General Psychology',
          coverUrl: r.cover_url || '',
          publishedAt: r.published_at,
          updatedAt: r.updated_at,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

export function createAdminBlogRouter(db: DatabaseAdapter): Router {
  const router = Router();
  const ready = ensureBlogTable(db);

  router.use(requireAuth, requireRole('SUPER_ADMIN', 'ADMIN'));
  router.use(async (_req, _res, next) => {
    try { await ready; next(); } catch (err) { next(err); }
  });

  // List all posts (including drafts) for admin dashboard
  router.get('/', async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const rows = await db.all<any>(
        `SELECT id, slug, title, summary, content, category, cover_url, is_published, published_at, created_at, updated_at
         FROM blog_posts
         ORDER BY updated_at DESC
         LIMIT 100`
      );
      res.json({
        posts: rows.map((r) => ({
          id: r.id,
          slug: r.slug,
          title: r.title,
          summary: r.summary || '',
          content: r.content,
          category: r.category || 'General Psychology',
          coverUrl: r.cover_url || '',
          isPublished: Number(r.is_published) === 1,
          publishedAt: r.published_at,
          createdAt: r.created_at,
          updatedAt: r.updated_at,
        })),
      });
    } catch (err) {
      next(err);
    }
  });

  // Create or update a blog post
  router.post('/', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = blogPostSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid blog post data' });
        return;
      }
      const d = parsed.data;
      const now = new Date().toISOString();
      const baseSlug = slugify(d.slug || d.title);
      const isPub = d.isPublished ? 1 : 0;

      if (d.id) {
        const existing = await db.get<any>(`SELECT id, slug FROM blog_posts WHERE id = ?`, [d.id]);
        if (!existing) {
          res.status(404).json({ error: 'Blog post not found' });
          return;
        }
        await db.run(
          `UPDATE blog_posts
           SET title = ?, slug = ?, summary = ?, content = ?, category = ?, cover_url = ?, is_published = ?, updated_at = ?
           WHERE id = ?`,
          [d.title, baseSlug, d.summary || '', d.content, d.category, d.coverUrl || '', isPub, now, d.id]
        );
        res.json({ ok: true, id: d.id, slug: baseSlug });
        return;
      }

      const id = newId('blog');
      let slug = baseSlug;
      const conflict = await db.get<any>(`SELECT id FROM blog_posts WHERE LOWER(slug) = ?`, [slug]);
      if (conflict) slug = `${baseSlug}-${Date.now().toString().slice(-4)}`;

      await db.run(
        `INSERT INTO blog_posts (id, slug, title, summary, content, category, cover_url, is_published, published_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [id, slug, d.title, d.summary || '', d.content, d.category, d.coverUrl || '', isPub, now, now, now]
      );
      res.status(201).json({ ok: true, id, slug });
    } catch (err) {
      next(err);
    }
  });

  // Delete a blog post
  router.delete('/:id', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const id = String(req.params.id || '');
      await db.run(`DELETE FROM blog_posts WHERE id = ?`, [id]);
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
