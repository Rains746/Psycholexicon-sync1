import { Router } from 'express';
import { z } from 'zod';
import { DatabaseAdapter } from '../db/database';
import { AuthedRequest, recordAudit, requireAuth, requireRole } from '../middleware/auth';
import { newId, sanitizeText } from '../utils/crypto';
import { ALLOWED_QUESTION_TYPES, REQUIRED_16_SECTIONS, validateLessonSections, validateQuestionRecord } from '../services/validationEngine';

const lessonSectionSchema = z.object({
  title: z.string(),
  content: z.string().optional(),
  html: z.string().optional(),
  tables: z.array(z.unknown()).optional(),
  mathExpressions: z.array(z.string()).optional(),
  references: z.array(z.string()).optional(),
  images: z.array(z.object({ url: z.string(), caption: z.string().optional() })).optional(),
});

const lessonSchema = z.object({
  id: z.string().min(2).max(80).regex(/^[a-zA-Z0-9_-]+$/).optional(),
  title: z.string().min(2).max(240),
  category_id: z.string().min(1),
  stage_id: z.string().min(1),
  unit_id: z.string().min(1),
  part_id: z.string().min(1),
  sections: z.array(lessonSectionSchema),
  status: z.enum(['draft', 'in_review', 'published', 'archived']).optional().default('draft'),
  change_note: z.string().max(400).optional().default(''),
});

const questionSchema = z.object({
  id: z.string().min(2).max(80).regex(/^[a-zA-Z0-9_-]+$/).optional(),
  category_id: z.string().min(1),
  unit_id: z.string().min(1),
  part_id: z.string().min(1),
  question_type: z.enum(ALLOWED_QUESTION_TYPES),
  question_text: z.string().min(3),
  options: z.unknown(),
  correct_answer: z.unknown(),
  explanation: z.string().default(''),
  difficulty: z.enum(['easy', 'medium', 'hard']).optional().default('medium'),
  topic_tags: z.array(z.string()).optional().default([]),
  source_reference: z.string().optional().default(''),
  status: z.enum(['draft', 'published', 'archived']).optional().default('draft'),
});

const gameConfigSchema = z.object({
  id: z.string().min(2).max(80).regex(/^[a-zA-Z0-9_-]+$/).optional(),
  game_mode: z.string().min(2).max(80),
  display_name: z.string().min(2).max(160),
  description: z.string().optional().default(''),
  enabled: z.boolean().optional().default(true),
  min_app_version: z.string().regex(/^\d+\.\d+\.\d+$/).optional().default('1.0.0'),
  category_ids: z.array(z.string()).optional().default([]),
  allowed_question_types: z.array(z.enum(ALLOWED_QUESTION_TYPES)).min(1),
  mapped_question_ids: z.array(z.string()).optional().default([]),
  difficulty_config: z.record(z.unknown()).optional().default({}),
  scoring_rules: z.record(z.unknown()).optional().default({}),
});

export function createContentRouter(db: DatabaseAdapter): Router {
  const router = Router();
  router.use(requireAuth);

  // ---------------- LESSONS ----------------
  router.get('/lessons/template', (_req, res) => {
    res.json({
      sections: REQUIRED_16_SECTIONS.map((title) => ({ title, content: '' })),
    });
  });

  router.get('/lessons', async (req, res, next) => {
    try {
      const { category_id, unit_id, part_id, status } = req.query as Record<string, string | undefined>;
      const where: string[] = [];
      const params: unknown[] = [];
      if (category_id) { where.push('category_id = ?'); params.push(category_id); }
      if (unit_id) { where.push('unit_id = ?'); params.push(unit_id); }
      if (part_id) { where.push('part_id = ?'); params.push(part_id); }
      if (status) { where.push('status = ?'); params.push(status); }
      const rows = await db.all<{ sections_json: string; [k: string]: unknown }>(
        `SELECT * FROM lessons${where.length ? ' WHERE ' + where.join(' AND ') : ''} ORDER BY updated_at DESC`,
        params
      );
      res.json({
        items: rows.map((r) => ({ ...r, sections: JSON.parse(r.sections_json) })),
        total: rows.length,
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/lessons/:id/revisions', async (req, res, next) => {
    try {
      const revs = await db.all<{ sections_json: string; [k: string]: unknown }>(
        'SELECT * FROM lesson_revisions WHERE lesson_id = ? ORDER BY content_version DESC',
        [req.params.id]
      );
      res.json({ revisions: revs.map((r) => ({ ...r, sections: JSON.parse(r.sections_json) })) });
    } catch (err) {
      next(err);
    }
  });

  router.post('/lessons', requireRole('SUPER_ADMIN', 'ADMIN', 'EDITOR'), async (req: AuthedRequest, res, next) => {
    try {
      const parsed = lessonSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid lesson payload', details: parsed.error.flatten() });
        return;
      }
      const d = parsed.data;
      const id = d.id || newId('les');

      // Block publishing an incomplete or structurally invalid lesson
      if (d.status === 'published') {
        const issues = validateLessonSections(id, d.sections).filter((i) => i.severity === 'ERROR');
        if (issues.length > 0) {
          res.status(422).json({ error: 'Cannot publish an incomplete or structurally invalid 16-section lesson.', issues });
          return;
        }
      }

      const now = new Date().toISOString();
      const sectionsJson = JSON.stringify(d.sections);
      await db.run(
        `INSERT INTO lessons (id, title, category_id, stage_id, unit_id, part_id, sections_json, status, content_version, autosave_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
        [id, sanitizeText(d.title), d.category_id, d.stage_id, d.unit_id, d.part_id, sectionsJson, d.status, now, now, now]
      );
      await db.run(
        `INSERT INTO lesson_revisions (id, lesson_id, content_version, title, sections_json, edited_by, change_note, created_at)
         VALUES (?, ?, 1, ?, ?, ?, ?, ?)`,
        [newId('lrev'), id, sanitizeText(d.title), sectionsJson, req.user!.email, d.change_note || 'Initial creation', now]
      );
      await recordAudit(db, req.user, 'CREATE_LESSON', 'lesson', id, { part_id: d.part_id, status: d.status });
      res.status(201).json({ id, ...d, content_version: 1, created_at: now, updated_at: now });
    } catch (err) {
      next(err);
    }
  });

  router.put('/lessons/:id', requireRole('SUPER_ADMIN', 'ADMIN', 'EDITOR'), async (req: AuthedRequest, res, next) => {
    try {
      const id = req.params.id;
      const existing = await db.get<{ id: string; content_version: number; title: string; sections_json: string; status: string }>('SELECT * FROM lessons WHERE id = ?', [id]);
      if (!existing) {
        res.status(404).json({ error: `Lesson "${id}" not found` });
        return;
      }
      const parsed = lessonSchema.partial().safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid lesson update payload', details: parsed.error.flatten() });
        return;
      }
      const d = parsed.data;
      const nextSections = d.sections ?? JSON.parse(existing.sections_json);
      const nextStatus = d.status ?? existing.status;

      if (nextStatus === 'published') {
        const issues = validateLessonSections(id, nextSections).filter((i) => i.severity === 'ERROR');
        if (issues.length > 0) {
          res.status(422).json({ error: 'Cannot publish an incomplete or structurally invalid 16-section lesson.', issues });
          return;
        }
      }

      const now = new Date().toISOString();
      const nextVersion = Number(existing.content_version) + 1;
      const nextTitle = d.title ? sanitizeText(d.title) : existing.title;
      const sectionsJson = JSON.stringify(nextSections);

      await db.run(
        `UPDATE lessons SET title = ?, sections_json = ?, status = ?, content_version = ?, autosave_at = ?, updated_at = ? WHERE id = ?`,
        [nextTitle, sectionsJson, nextStatus, nextVersion, now, now, id]
      );
      await db.run(
        `INSERT INTO lesson_revisions (id, lesson_id, content_version, title, sections_json, edited_by, change_note, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [newId('lrev'), id, nextVersion, nextTitle, sectionsJson, req.user!.email, d.change_note || 'Updated lesson', now]
      );
      await recordAudit(db, req.user, 'UPDATE_LESSON', 'lesson', id, { version: nextVersion, status: nextStatus });
      res.json({ id, title: nextTitle, sections: nextSections, status: nextStatus, content_version: nextVersion, updated_at: now });
    } catch (err) {
      next(err);
    }
  });

  // ---------------- QUESTIONS ----------------
  router.get('/questions', async (req, res, next) => {
    try {
      const { category_id, unit_id, part_id, question_type, difficulty, status, page = '1', limit = '50' } = req.query as Record<string, string | undefined>;
      const where: string[] = [];
      const params: unknown[] = [];
      if (category_id) { where.push('category_id = ?'); params.push(category_id); }
      if (unit_id) { where.push('unit_id = ?'); params.push(unit_id); }
      if (part_id) { where.push('part_id = ?'); params.push(part_id); }
      if (question_type) { where.push('question_type = ?'); params.push(question_type); }
      if (difficulty) { where.push('difficulty = ?'); params.push(difficulty); }
      if (status) { where.push('status = ?'); params.push(status); }

      const pageNum = Math.max(1, parseInt(page || '1', 10) || 1);
      const limitNum = Math.min(200, Math.max(1, parseInt(limit || '50', 10) || 50));
      const offset = (pageNum - 1) * limitNum;

      const countRow = await db.get<{ cnt: number }>(`SELECT COUNT(*) as cnt FROM questions${where.length ? ' WHERE ' + where.join(' AND ') : ''}`, params);
      const rows = await db.all<{ options_json: string; correct_answer_json: string; topic_tags_json: string; [k: string]: unknown }>(
        `SELECT * FROM questions${where.length ? ' WHERE ' + where.join(' AND ') : ''} ORDER BY updated_at DESC LIMIT ? OFFSET ?`,
        [...params, limitNum, offset]
      );
      res.json({
        items: rows.map((r) => ({
          ...r,
          options: JSON.parse(r.options_json),
          correct_answer: JSON.parse(r.correct_answer_json),
          topic_tags: JSON.parse(r.topic_tags_json),
        })),
        pagination: { page: pageNum, limit: limitNum, total: Number(countRow?.cnt || 0) },
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/questions', requireRole('SUPER_ADMIN', 'ADMIN', 'EDITOR'), async (req: AuthedRequest, res, next) => {
    try {
      const parsed = questionSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid question payload', details: parsed.error.flatten() });
        return;
      }
      const d = parsed.data;
      const id = d.id || newId('qst');
      const [cats, units, parts] = await Promise.all([
        db.all<{ id: string }>('SELECT id FROM categories'),
        db.all<{ id: string }>('SELECT id FROM units'),
        db.all<{ id: string }>('SELECT id FROM parts'),
      ]);
      const issues = validateQuestionRecord(
        {
          id,
          category_id: d.category_id,
          unit_id: d.unit_id,
          part_id: d.part_id,
          question_type: d.question_type,
          question_text: d.question_text,
          options_json: JSON.stringify(d.options),
          correct_answer_json: JSON.stringify(d.correct_answer),
          explanation: d.explanation,
          source_reference: d.source_reference,
        },
        new Set(cats.map((c) => c.id)),
        new Set(units.map((u) => u.id)),
        new Set(parts.map((p) => p.id))
      ).filter((i) => i.severity === 'ERROR');

      if (issues.length > 0 && d.status === 'published') {
        res.status(422).json({ error: 'Question validation failed', issues });
        return;
      }

      const now = new Date().toISOString();
      await db.run(
        `INSERT INTO questions (id, category_id, unit_id, part_id, question_type, question_text, options_json, correct_answer_json, explanation, difficulty, topic_tags_json, source_reference, status, version, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
        [
          id, d.category_id, d.unit_id, d.part_id, d.question_type, sanitizeText(d.question_text),
          JSON.stringify(d.options), JSON.stringify(d.correct_answer), sanitizeText(d.explanation),
          d.difficulty, JSON.stringify(d.topic_tags), sanitizeText(d.source_reference), d.status, now, now,
        ]
      );
      await recordAudit(db, req.user, 'CREATE_QUESTION', 'question', id, { type: d.question_type });
      res.status(201).json({ id, ...d, version: 1, created_at: now, updated_at: now });
    } catch (err) {
      next(err);
    }
  });

  router.put('/questions/:id', requireRole('SUPER_ADMIN', 'ADMIN', 'EDITOR'), async (req: AuthedRequest, res, next) => {
    try {
      const id = req.params.id;
      const existing = await db.get('SELECT * FROM questions WHERE id = ?', [id]);
      if (!existing) {
        res.status(404).json({ error: `Question "${id}" not found` });
        return;
      }
      const parsed = questionSchema.partial().safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid question update', details: parsed.error.flatten() });
        return;
      }
      const d = parsed.data;
      const now = new Date().toISOString();
      await db.run(
        `UPDATE questions
         SET question_text = COALESCE(?, question_text),
             options_json = COALESCE(?, options_json),
             correct_answer_json = COALESCE(?, correct_answer_json),
             explanation = COALESCE(?, explanation),
             difficulty = COALESCE(?, difficulty),
             topic_tags_json = COALESCE(?, topic_tags_json),
             source_reference = COALESCE(?, source_reference),
             status = COALESCE(?, status),
             version = version + 1,
             updated_at = ?
         WHERE id = ?`,
        [
          d.question_text !== undefined ? sanitizeText(d.question_text) : null,
          d.options !== undefined ? JSON.stringify(d.options) : null,
          d.correct_answer !== undefined ? JSON.stringify(d.correct_answer) : null,
          d.explanation !== undefined ? sanitizeText(d.explanation) : null,
          d.difficulty ?? null,
          d.topic_tags !== undefined ? JSON.stringify(d.topic_tags) : null,
          d.source_reference !== undefined ? sanitizeText(d.source_reference) : null,
          d.status ?? null,
          now,
          id,
        ]
      );
      await recordAudit(db, req.user, 'UPDATE_QUESTION', 'question', id);
      res.json({ id, updated_at: now });
    } catch (err) {
      next(err);
    }
  });

  // ---------------- GAME CONTENT CONFIGS ----------------
  router.get('/games', async (_req, res, next) => {
    try {
      const rows = await db.all<{
        category_ids_json: string; allowed_question_types_json: string; mapped_question_ids_json: string;
        difficulty_config_json: string; scoring_rules_json: string; enabled: number; [k: string]: unknown;
      }>('SELECT * FROM game_configs ORDER BY game_mode ASC');
      res.json({
        items: rows.map((r) => ({
          ...r,
          enabled: Boolean(r.enabled),
          category_ids: JSON.parse(r.category_ids_json),
          allowed_question_types: JSON.parse(r.allowed_question_types_json),
          mapped_question_ids: JSON.parse(r.mapped_question_ids_json),
          difficulty_config: JSON.parse(r.difficulty_config_json),
          scoring_rules: JSON.parse(r.scoring_rules_json),
        })),
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/games', requireRole('SUPER_ADMIN', 'ADMIN', 'EDITOR'), async (req: AuthedRequest, res, next) => {
    try {
      const parsed = gameConfigSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid game config payload', details: parsed.error.flatten() });
        return;
      }
      const d = parsed.data;
      const id = d.id || newId('gam');
      const now = new Date().toISOString();
      await db.run(
        `INSERT INTO game_configs (id, game_mode, display_name, description, enabled, min_app_version, category_ids_json, allowed_question_types_json, mapped_question_ids_json, difficulty_config_json, scoring_rules_json, version, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
        [
          id, d.game_mode, sanitizeText(d.display_name), sanitizeText(d.description),
          d.enabled ? 1 : 0, d.min_app_version, JSON.stringify(d.category_ids),
          JSON.stringify(d.allowed_question_types), JSON.stringify(d.mapped_question_ids),
          JSON.stringify(d.difficulty_config), JSON.stringify(d.scoring_rules), now, now,
        ]
      );
      await recordAudit(db, req.user, 'CREATE_GAME_CONFIG', 'game', id, { game_mode: d.game_mode });
      res.status(201).json({ id, ...d, version: 1 });
    } catch (err) {
      next(err);
    }
  });

  router.put('/games/:id', requireRole('SUPER_ADMIN', 'ADMIN', 'EDITOR'), async (req: AuthedRequest, res, next) => {
    try {
      const id = req.params.id;
      const existing = await db.get('SELECT id FROM game_configs WHERE id = ?', [id]);
      if (!existing) {
        res.status(404).json({ error: `Game config "${id}" not found` });
        return;
      }
      const parsed = gameConfigSchema.partial().safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid game config update', details: parsed.error.flatten() });
        return;
      }
      const d = parsed.data;
      const now = new Date().toISOString();
      await db.run(
        `UPDATE game_configs
         SET display_name = COALESCE(?, display_name),
             description = COALESCE(?, description),
             enabled = COALESCE(?, enabled),
             min_app_version = COALESCE(?, min_app_version),
             category_ids_json = COALESCE(?, category_ids_json),
             allowed_question_types_json = COALESCE(?, allowed_question_types_json),
             mapped_question_ids_json = COALESCE(?, mapped_question_ids_json),
             difficulty_config_json = COALESCE(?, difficulty_config_json),
             scoring_rules_json = COALESCE(?, scoring_rules_json),
             version = version + 1,
             updated_at = ?
         WHERE id = ?`,
        [
          d.display_name !== undefined ? sanitizeText(d.display_name) : null,
          d.description !== undefined ? sanitizeText(d.description) : null,
          d.enabled !== undefined ? (d.enabled ? 1 : 0) : null,
          d.min_app_version ?? null,
          d.category_ids !== undefined ? JSON.stringify(d.category_ids) : null,
          d.allowed_question_types !== undefined ? JSON.stringify(d.allowed_question_types) : null,
          d.mapped_question_ids !== undefined ? JSON.stringify(d.mapped_question_ids) : null,
          d.difficulty_config !== undefined ? JSON.stringify(d.difficulty_config) : null,
          d.scoring_rules !== undefined ? JSON.stringify(d.scoring_rules) : null,
          now,
          id,
        ]
      );
      await recordAudit(db, req.user, 'UPDATE_GAME_CONFIG', 'game', id);
      res.json({ id, updated_at: now });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
