import { Router } from 'express';
import { z } from 'zod';
import { DatabaseAdapter } from '../db/database';
import { AuthedRequest, recordAudit, requireAuth, requireRole } from '../middleware/auth';
import { newId, sanitizeText } from '../utils/crypto';

const itemSchema = z.object({
  id: z.string().min(2).max(80).regex(/^[a-zA-Z0-9_-]+$/).optional(),
  name: z.string().min(1).max(200),
  description: z.string().max(2000).optional().default(''),
  parent_id: z.string().nullable().optional(),
  display_order: z.number().int().min(0).optional().default(0),
  status: z.enum(['draft', 'published', 'archived']).optional().default('draft'),
});

const reorderSchema = z.object({
  orderedIds: z.array(z.string().min(1)).min(1),
});

type LevelTable = 'categories' | 'stages' | 'units' | 'parts';

const PARENT_TABLE: Record<LevelTable, LevelTable | null> = {
  categories: null,
  stages: 'categories',
  units: 'stages',
  parts: 'units',
};

const ID_PREFIX: Record<LevelTable, string> = {
  categories: 'cat',
  stages: 'stg',
  units: 'unit',
  parts: 'part',
};

export function createCurriculumRouter(db: DatabaseAdapter): Router {
  const router = Router();
  router.use(requireAuth);

  // Full hierarchical tree + orphan detection
  router.get('/curriculum', async (_req, res, next) => {
    try {
      const categories = await db.all<{ id: string; [k: string]: unknown }>('SELECT * FROM categories ORDER BY display_order ASC');
      const stages = await db.all<{ id: string; parent_id: string; [k: string]: unknown }>('SELECT * FROM stages ORDER BY display_order ASC');
      const units = await db.all<{ id: string; parent_id: string; [k: string]: unknown }>('SELECT * FROM units ORDER BY display_order ASC');
      const parts = await db.all<{ id: string; parent_id: string; [k: string]: unknown }>('SELECT * FROM parts ORDER BY display_order ASC');
      const lessons = await db.all<{ id: string; part_id: string; title: string; status: string; content_version: number }>('SELECT id, part_id, title, status, content_version FROM lessons');

      const lessonByPart = new Map(lessons.map((l) => [l.part_id, l]));
      const catIds = new Set(categories.map((c) => c.id));
      const stageIds = new Set(stages.map((s) => s.id));
      const unitIds = new Set(units.map((u) => u.id));

      const orphans = {
        stages: stages.filter((s) => !catIds.has(s.parent_id)),
        units: units.filter((u) => !stageIds.has(u.parent_id)),
        parts: parts.filter((p) => !unitIds.has(p.parent_id)),
      };

      const tree = categories.map((cat) => ({
        ...cat,
        stages: stages.filter((s) => s.parent_id === cat.id).map((stg) => ({
          ...stg,
          units: units.filter((u) => u.parent_id === stg.id).map((unit) => ({
            ...unit,
            parts: parts.filter((p) => p.parent_id === unit.id).map((part) => ({
              ...part,
              lesson: lessonByPart.get(part.id) || null,
            })),
          })),
        })),
      }));

      res.json({ tree, orphans });
    } catch (err) {
      next(err);
    }
  });

  // Bulk export
  router.get('/curriculum/export', async (_req, res, next) => {
    try {
      const [categories, stages, units, parts] = await Promise.all([
        db.all('SELECT * FROM categories ORDER BY display_order ASC'),
        db.all('SELECT * FROM stages ORDER BY display_order ASC'),
        db.all('SELECT * FROM units ORDER BY display_order ASC'),
        db.all('SELECT * FROM parts ORDER BY display_order ASC'),
      ]);
      res.json({ exportedAt: new Date().toISOString(), categories, stages, units, parts });
    } catch (err) {
      next(err);
    }
  });

  // Bulk import (preserves existing IDs, prevents duplicates)
  router.post('/curriculum/import', requireRole('SUPER_ADMIN', 'ADMIN', 'EDITOR'), async (req: AuthedRequest, res, next) => {
    try {
      const payload = req.body as { categories?: unknown[]; stages?: unknown[]; units?: unknown[]; parts?: unknown[] };
      const now = new Date().toISOString();
      const counts = { categories: 0, stages: 0, units: 0, parts: 0 };

      for (const table of ['categories', 'stages', 'units', 'parts'] as LevelTable[]) {
        const rows = Array.isArray(payload[table]) ? payload[table]! : [];
        for (const raw of rows) {
          const parsed = itemSchema.safeParse(raw);
          if (!parsed.success) {
            res.status(400).json({ error: `Invalid ${table} item in bulk import`, details: parsed.error.flatten() });
            return;
          }
          const d = parsed.data;
          const id = d.id || newId(ID_PREFIX[table]);
          const existing = await db.get<{ content_version: number }>(`SELECT content_version FROM ${table} WHERE id = ?`, [id]);
          if (existing) {
            await db.run(
              `UPDATE ${table} SET name = ?, description = ?, parent_id = ?, display_order = ?, status = ?, content_version = ?, updated_at = ? WHERE id = ?`,
              [sanitizeText(d.name), sanitizeText(d.description), d.parent_id ?? null, d.display_order, d.status, Number(existing.content_version) + 1, now, id]
            );
          } else {
            await db.run(
              `INSERT INTO ${table} (id, name, description, parent_id, display_order, status, content_version, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`,
              [id, sanitizeText(d.name), sanitizeText(d.description), d.parent_id ?? null, d.display_order, d.status, now, now]
            );
          }
          counts[table]++;
        }
      }

      await recordAudit(db, req.user, 'BULK_IMPORT_CURRICULUM', 'curriculum', 'bulk', counts);
      res.status(201).json({ imported: counts });
    } catch (err) {
      next(err);
    }
  });

  // Register CRUD + Reorder + Archive for categories, stages, units, parts
  for (const table of ['categories', 'stages', 'units', 'parts'] as LevelTable[]) {
    const parentTable = PARENT_TABLE[table];

    router.get(`/${table}`, async (req, res, next) => {
      try {
        const parentId = req.query.parent_id as string | undefined;
        const status = req.query.status as string | undefined;
        const where: string[] = [];
        const params: unknown[] = [];
        if (parentId) { where.push('parent_id = ?'); params.push(parentId); }
        if (status) { where.push('status = ?'); params.push(status); }
        const sql = `SELECT * FROM ${table}${where.length ? ' WHERE ' + where.join(' AND ') : ''} ORDER BY display_order ASC, created_at ASC`;
        const items = await db.all(sql, params);
        res.json({ items, total: items.length });
      } catch (err) {
        next(err);
      }
    });

    router.post(`/${table}`, requireRole('SUPER_ADMIN', 'ADMIN', 'EDITOR'), async (req: AuthedRequest, res, next) => {
      try {
        const parsed = itemSchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: `Invalid ${table} payload`, details: parsed.error.flatten() });
          return;
        }
        const d = parsed.data;
        if (parentTable) {
          if (!d.parent_id) {
            res.status(400).json({ error: `${table} requires a valid parent_id from ${parentTable}` });
            return;
          }
          const parentExists = await db.get(`SELECT id FROM ${parentTable} WHERE id = ?`, [d.parent_id]);
          if (!parentExists) {
            res.status(400).json({ error: `Parent "${d.parent_id}" not found in ${parentTable}` });
            return;
          }
        }
        const id = d.id || newId(ID_PREFIX[table]);
        const dup = await db.get(`SELECT id FROM ${table} WHERE id = ?`, [id]);
        if (dup) {
          res.status(409).json({ error: `Duplicate ID "${id}" already exists in ${table}` });
          return;
        }
        const now = new Date().toISOString();
        await db.run(
          `INSERT INTO ${table} (id, name, description, parent_id, display_order, status, content_version, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`,
          [id, sanitizeText(d.name), sanitizeText(d.description), d.parent_id ?? null, d.display_order, d.status, now, now]
        );
        const created = await db.get(`SELECT * FROM ${table} WHERE id = ?`, [id]);
        await recordAudit(db, req.user, `CREATE_${table.toUpperCase()}`, table, id, { name: d.name });
        res.status(201).json(created);
      } catch (err) {
        next(err);
      }
    });

    router.put(`/${table}/reorder`, requireRole('SUPER_ADMIN', 'ADMIN', 'EDITOR'), async (req: AuthedRequest, res, next) => {
      try {
        const parsed = reorderSchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: 'orderedIds array is required' });
          return;
        }
        const now = new Date().toISOString();
        for (let i = 0; i < parsed.data.orderedIds.length; i++) {
          await db.run(
            `UPDATE ${table} SET display_order = ?, updated_at = ? WHERE id = ?`,
            [i, now, parsed.data.orderedIds[i]]
          );
        }
        await recordAudit(db, req.user, `REORDER_${table.toUpperCase()}`, table, 'batch', { count: parsed.data.orderedIds.length });
        res.json({ reordered: parsed.data.orderedIds.length });
      } catch (err) {
        next(err);
      }
    });

    router.put(`/${table}/:id`, requireRole('SUPER_ADMIN', 'ADMIN', 'EDITOR'), async (req: AuthedRequest, res, next) => {
      try {
        const id = req.params.id;
        const existing = await db.get<{ id: string; parent_id: string | null; content_version: number }>(`SELECT * FROM ${table} WHERE id = ?`, [id]);
        if (!existing) {
          res.status(404).json({ error: `${table} item "${id}" not found` });
          return;
        }
        const parsed = itemSchema.partial().safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: 'Invalid update payload', details: parsed.error.flatten() });
          return;
        }
        const d = parsed.data;
        if (parentTable && d.parent_id) {
          const parentExists = await db.get(`SELECT id FROM ${parentTable} WHERE id = ?`, [d.parent_id]);
          if (!parentExists) {
            res.status(400).json({ error: `Parent "${d.parent_id}" not found in ${parentTable}` });
            return;
          }
        }
        const now = new Date().toISOString();
        await db.run(
          `UPDATE ${table}
           SET name = COALESCE(?, name),
               description = COALESCE(?, description),
               parent_id = COALESCE(?, parent_id),
               display_order = COALESCE(?, display_order),
               status = COALESCE(?, status),
               content_version = content_version + 1,
               updated_at = ?
           WHERE id = ?`,
          [
            d.name !== undefined ? sanitizeText(d.name) : null,
            d.description !== undefined ? sanitizeText(d.description) : null,
            d.parent_id !== undefined ? d.parent_id : null,
            d.display_order !== undefined ? d.display_order : null,
            d.status !== undefined ? d.status : null,
            now,
            id,
          ]
        );
        const updated = await db.get(`SELECT * FROM ${table} WHERE id = ?`, [id]);
        await recordAudit(db, req.user, `UPDATE_${table.toUpperCase()}`, table, id);
        res.json(updated);
      } catch (err) {
        next(err);
      }
    });

    router.post(`/${table}/:id/archive`, requireRole('SUPER_ADMIN', 'ADMIN'), async (req: AuthedRequest, res, next) => {
      try {
        const id = req.params.id;
        const resUpdate = await db.run(`UPDATE ${table} SET status = 'archived', updated_at = ? WHERE id = ?`, [new Date().toISOString(), id]);
        if (resUpdate.changes === 0) {
          res.status(404).json({ error: `${table} item "${id}" not found` });
          return;
        }
        await recordAudit(db, req.user, `ARCHIVE_${table.toUpperCase()}`, table, id);
        res.json({ id, status: 'archived' });
      } catch (err) {
        next(err);
      }
    });
  }

  return router;
}
