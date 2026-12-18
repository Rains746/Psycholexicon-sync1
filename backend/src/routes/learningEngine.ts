import { Router, Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { DatabaseAdapter } from '../db/database';
import { env } from '../config/env';
import { newId } from '../utils/crypto';

export type MasteryState = 'not_started' | 'learning' | 'needs_revision' | 'understood' | 'mastered';

interface LearnerJwtPayload {
  sub: string;
  email: string;
  fullName: string;
  role: 'LEARNER';
}

type LearnerRequest = Request & { learner?: LearnerJwtPayload };

function requireLearnerAuth(req: LearnerRequest, res: Response, next: NextFunction): void {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Missing learner auth token' });
    return;
  }
  try {
    const decoded = jwt.verify(header.slice(7), env.jwtSecret, { algorithms: ['HS256'] }) as LearnerJwtPayload;
    if (decoded.role !== 'LEARNER' || !decoded.sub) {
      res.status(403).json({ error: 'Invalid learner token' });
      return;
    }
    req.learner = decoded;
    next();
  } catch {
    res.status(401).json({ error: 'Invalid or expired learner token' });
  }
}

/**
 * Transparent, evidence-based mastery state evaluation.
 * Reading completion alone NEVER grants mastery.
 * A single correct answer NEVER grants mastery.
 */
export function evaluateMasteryState(params: {
  totalAttempts: number;
  correctAttempts: number;
  recallAttempts: number;
  applicationAttempts: number;
  distinctDaysPracticed: number;
  lastOutcome: 'correct' | 'incorrect' | 'partial';
}): MasteryState {
  const { totalAttempts, correctAttempts, recallAttempts, applicationAttempts, distinctDaysPracticed, lastOutcome } = params;
  if (totalAttempts <= 0) return 'learning';
  if (lastOutcome === 'incorrect') return 'needs_revision';

  const accuracy = correctAttempts / totalAttempts;
  if (accuracy < 0.6) return 'needs_revision';

  if (
    totalAttempts >= 4 &&
    accuracy >= 0.85 &&
    distinctDaysPracticed >= 2 &&
    (recallAttempts >= 1 || applicationAttempts >= 1)
  ) {
    return 'mastered';
  }

  if (totalAttempts >= 2 && accuracy >= 0.75) {
    return 'understood';
  }

  return 'learning';
}

/**
 * Modular SM-2-inspired spaced repetition scheduler.
 * Deterministic and easy to tune independently of route logic.
 */
export function computeNextRevision(params: {
  previousIntervalDays: number;
  previousEase: number;
  previousRepetitions: number;
  outcome: 'correct' | 'incorrect' | 'partial';
  now?: Date;
}): { dueAt: string; intervalDays: number; easeFactor: number; repetitions: number; priority: number } {
  const now = params.now || new Date();
  let ease = Number.isFinite(params.previousEase) ? params.previousEase : 2.5;
  let reps = Math.max(0, params.previousRepetitions);
  let interval = Math.max(1, params.previousIntervalDays);
  let priority = 50;

  if (params.outcome === 'incorrect') {
    reps = 0;
    interval = 1;
    ease = Math.max(1.3, Number((ease - 0.2).toFixed(2)));
    priority = 90;
  } else if (params.outcome === 'partial') {
    interval = Math.max(1, Math.round(interval * 1.1));
    ease = Math.max(1.3, Number((ease - 0.05).toFixed(2)));
    priority = 70;
  } else {
    reps += 1;
    if (reps === 1) interval = 1;
    else if (reps === 2) interval = 3;
    else interval = Math.max(4, Math.round(interval * ease));
    ease = Math.min(3.0, Number((ease + 0.1).toFixed(2)));
    priority = Math.max(10, 50 - reps * 10);
  }

  interval = Math.min(365, interval);
  const due = new Date(now.getTime() + interval * 24 * 60 * 60 * 1000);
  return { dueAt: due.toISOString(), intervalDays: interval, easeFactor: ease, repetitions: reps, priority };
}

/**
 * Strict eligibility check:
 * - A learner can ONLY be tested in arenas on lessons they have actually read/completed.
 * - For multiplayer, only mutually eligible lessons are allowed.
 * - XP never unlocks content.
 */
export function computeEligibleLessons(params: {
  requestedLessonIds: string[];
  completedOrReadLessonIds: string[];
  opponentLessonIds?: string[];
}): { eligible: string[]; blocked: string[] } {
  const selfSet = new Set(params.completedOrReadLessonIds);
  const oppSet = params.opponentLessonIds ? new Set(params.opponentLessonIds) : null;
  const eligible: string[] = [];
  const blocked: string[] = [];

  for (const id of params.requestedLessonIds) {
    const allowed = selfSet.has(id) && (!oppSet || oppSet.has(id));
    if (allowed) eligible.push(id);
    else blocked.push(id);
  }
  return { eligible, blocked };
}

const calibrationSchema = z.object({
  goal: z.enum(['exam', 'foundations', 'clinical', 'general']),
  knowledgeLevel: z.enum(['beginner', 'intermediate', 'advanced', 'revision']),
  readingStaminaMin: z.number().int().min(5).max(120),
  studyFrequencyDays: z.number().int().min(1).max(7),
  mainDifficulty: z.enum(['forgetting', 'concentration', 'understanding', 'application', 'mcqs']),
  preferredDurationMin: z.number().int().min(5).max(120),
  activeLessonId: z.string().min(1).max(80).nullable().optional(),
  activePathway: z.array(z.string().min(1).max(80)).max(200).optional(),
});

const lessonProgressSchema = z.object({
  lessonId: z.string().min(1).max(80),
  categoryId: z.string().min(1).max(80),
  status: z.enum(['not_started', 'reading', 'completed']),
  scrollPct: z.number().min(0).max(100),
  paragraphIdx: z.number().int().min(0).max(10000),
  readingSecondsDelta: z.number().int().min(0).max(14400).default(0),
  incrementSession: z.boolean().optional(),
});

const masteryAttemptSchema = z.object({
  conceptId: z.string().min(1).max(100),
  lessonId: z.string().min(1).max(80),
  categoryId: z.string().min(1).max(80),
  sourceType: z.enum(['concept', 'mcq', 'comprehension', 'application']),
  outcome: z.enum(['correct', 'incorrect', 'partial']),
  itemId: z.string().min(1).max(120).optional(),
});

const arenaResultSchema = z.object({
  mode: z.enum(['memory', 'lexicon', 'reasoning', 'application', 'exam', 'multiplayer_1v1']),
  lessonIds: z.array(z.string().min(1).max(80)).min(1).max(100),
  score: z.number().int().min(0).max(100000),
  totalQuestions: z.number().int().min(1).max(500),
  correctAnswers: z.number().int().min(0).max(500),
  durationSeconds: z.number().int().min(0).max(14400).default(0),
  isCompetitive: z.boolean().default(false),
});

const noteSchema = z.object({
  lessonId: z.string().min(1).max(80),
  kind: z.enum(['bookmark', 'highlight', 'note']),
  paragraphIdx: z.number().int().min(0).max(10000).default(0),
  quoteText: z.string().max(1000).optional(),
  noteText: z.string().max(2000).optional(),
});

export function createLearningEngineRouter(db: DatabaseAdapter): Router {
  const router = Router();
  router.use(requireLearnerAuth);

  // Full snapshot for offline-first hydration
  router.get('/state', async (req: LearnerRequest, res: Response) => {
    const learnerId = req.learner!.sub;
    const profile = await db.get<Record<string, unknown>>(
      'SELECT * FROM learner_trainer_profiles WHERE learner_id = ?',
      [learnerId]
    );
    const lessonProgress = await db.all<Record<string, unknown>>(
      'SELECT * FROM lesson_progress WHERE learner_id = ? ORDER BY last_read_at DESC',
      [learnerId]
    );
    const conceptMastery = await db.all<Record<string, unknown>>(
      'SELECT * FROM concept_mastery WHERE learner_id = ? ORDER BY updated_at DESC',
      [learnerId]
    );
    const revisionQueue = await db.all<Record<string, unknown>>(
      'SELECT * FROM revision_queue WHERE learner_id = ? ORDER BY priority DESC, due_at ASC',
      [learnerId]
    );
    const notes = await db.all<Record<string, unknown>>(
      'SELECT * FROM reading_notes WHERE learner_id = ? ORDER BY created_at DESC LIMIT 500',
      [learnerId]
    );

    res.json({
      profile: profile
        ? {
            goal: profile.goal,
            knowledgeLevel: profile.knowledge_level,
            readingStaminaMin: profile.reading_stamina_min,
            studyFrequencyDays: profile.study_frequency_days,
            mainDifficulty: profile.main_difficulty,
            preferredDurationMin: profile.preferred_duration_min,
            activeLessonId: profile.active_lesson_id,
            activePathway: JSON.parse(String(profile.active_pathway_json || '[]')),
            calibrationVersion: profile.calibration_version,
            calibratedAt: profile.calibrated_at,
            updatedAt: profile.updated_at,
          }
        : null,
      lessonProgress,
      conceptMastery,
      revisionQueue,
      notes,
    });
  });

  // Save or recalibrate Personal Reading Trainer profile WITHOUT erasing completed progress
  router.post('/calibration', async (req: LearnerRequest, res: Response) => {
    const parsed = calibrationSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid calibration payload', details: parsed.error.flatten() });
      return;
    }
    const learnerId = req.learner!.sub;
    const now = new Date().toISOString();
    const existing = await db.get<{ calibration_version: number; calibrated_at: string }>(
      'SELECT calibration_version, calibrated_at FROM learner_trainer_profiles WHERE learner_id = ?',
      [learnerId]
    );
    const d = parsed.data;
    const pathwayJson = JSON.stringify(d.activePathway || []);

    if (existing) {
      await db.run(
        `UPDATE learner_trainer_profiles
         SET goal = ?, knowledge_level = ?, reading_stamina_min = ?, study_frequency_days = ?,
             main_difficulty = ?, preferred_duration_min = ?, active_lesson_id = ?,
             active_pathway_json = ?, calibration_version = ?, updated_at = ?
         WHERE learner_id = ?`,
        [
          d.goal,
          d.knowledgeLevel,
          d.readingStaminaMin,
          d.studyFrequencyDays,
          d.mainDifficulty,
          d.preferredDurationMin,
          d.activeLessonId ?? null,
          pathwayJson,
          Number(existing.calibration_version) + 1,
          now,
          learnerId,
        ]
      );
    } else {
      await db.run(
        `INSERT INTO learner_trainer_profiles
         (learner_id, goal, knowledge_level, reading_stamina_min, study_frequency_days,
          main_difficulty, preferred_duration_min, active_lesson_id, active_pathway_json,
          calibration_version, calibrated_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
        [
          learnerId,
          d.goal,
          d.knowledgeLevel,
          d.readingStaminaMin,
          d.studyFrequencyDays,
          d.mainDifficulty,
          d.preferredDurationMin,
          d.activeLessonId ?? null,
          pathwayJson,
          now,
          now,
        ]
      );
    }

    res.json({ ok: true, updatedAt: now, calibrationVersion: existing ? Number(existing.calibration_version) + 1 : 1 });
  });

  // Auto-save reading position & time (monotonic completion protection)
  router.post('/progress', async (req: LearnerRequest, res: Response) => {
    const parsed = lessonProgressSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid progress payload', details: parsed.error.flatten() });
      return;
    }
    const learnerId = req.learner!.sub;
    const d = parsed.data;
    const now = new Date().toISOString();

    await db.run(
      `INSERT INTO lesson_progress
       (learner_id, lesson_id, category_id, status, scroll_pct, paragraph_idx,
        reading_seconds, sessions_count, completed_at, last_read_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (learner_id, lesson_id) DO UPDATE SET
        status = CASE WHEN lesson_progress.status = 'completed' THEN 'completed'
                      WHEN lesson_progress.status = 'reading' AND excluded.status = 'not_started' THEN 'reading'
                      ELSE excluded.status END,
        scroll_pct = CASE WHEN lesson_progress.scroll_pct > excluded.scroll_pct THEN lesson_progress.scroll_pct ELSE excluded.scroll_pct END,
        paragraph_idx = excluded.paragraph_idx,
        reading_seconds = lesson_progress.reading_seconds + excluded.reading_seconds,
        sessions_count = lesson_progress.sessions_count + excluded.sessions_count,
        completed_at = COALESCE(lesson_progress.completed_at, excluded.completed_at),
        last_read_at = excluded.last_read_at, updated_at = excluded.updated_at`,
      [learnerId, d.lessonId, d.categoryId, d.status, d.scrollPct, d.paragraphIdx,
        d.readingSecondsDelta, d.incrementSession ? 1 : 0, d.status === 'completed' ? now : null, now, now]
    );
    const saved = await db.get<{ status: string; scroll_pct: number; paragraph_idx: number; reading_seconds: number }>(
      'SELECT status, scroll_pct, paragraph_idx, reading_seconds FROM lesson_progress WHERE learner_id = ? AND lesson_id = ?',
      [learnerId, d.lessonId]
    );
    res.json({ ok: true, lessonId: d.lessonId, status: saved?.status,
      scrollPct: saved?.scroll_pct, paragraphIdx: saved?.paragraph_idx, readingSeconds: saved?.reading_seconds });

  });

  // Save bookmark, highlight, or personal note
  router.post('/notes', async (req: LearnerRequest, res: Response) => {
    const parsed = noteSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid note payload', details: parsed.error.flatten() });
      return;
    }
    const learnerId = req.learner!.sub;
    const d = parsed.data;
    const id = newId('note');
    const now = new Date().toISOString();

    await db.run(
      `INSERT INTO reading_notes
       (id, learner_id, lesson_id, kind, paragraph_idx, quote_text, note_text, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, learnerId, d.lessonId, d.kind, d.paragraphIdx, d.quoteText ?? null, d.noteText ?? null, now, now]
    );

    res.status(201).json({ ok: true, id, createdAt: now });
  });

  // Record comprehension / recall / MCQ / application attempt and update mastery + revision queue
  router.post('/mastery/attempt', async (req: LearnerRequest, res: Response) => {
    const parsed = masteryAttemptSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid mastery attempt payload', details: parsed.error.flatten() });
      return;
    }
    const learnerId = req.learner!.sub;
    const d = parsed.data;
    const now = new Date();
    const nowIso = now.toISOString();
    const today = nowIso.slice(0, 10);
    const completed = await db.get<{ status: string }>(
      'SELECT status FROM lesson_progress WHERE learner_id = ? AND lesson_id = ?', [learnerId, d.lessonId]
    );
    if (completed?.status !== 'completed') {
      res.status(409).json({ error: 'Complete this lesson before recording mastery' });
      return;
    }


    const existing = await db.get<{
      total_attempts: number;
      correct_attempts: number;
      recall_attempts: number;
      recall_correct: number;
      application_attempts: number;
      application_correct: number;
      distinct_days_practiced: number;
      last_practice_day: string | null;
    }>(
      'SELECT * FROM concept_mastery WHERE learner_id = ? AND concept_id = ?',
      [learnerId, d.conceptId]
    );

    const isCorrect = d.outcome === 'correct' ? 1 : 0;
    const totalAttempts = (existing?.total_attempts || 0) + 1;
    const correctAttempts = (existing?.correct_attempts || 0) + isCorrect;
    const recallAttempts = (existing?.recall_attempts || 0) + (d.sourceType === 'concept' || d.sourceType === 'comprehension' ? 1 : 0);
    const recallCorrect = (existing?.recall_correct || 0) + (d.sourceType === 'concept' || d.sourceType === 'comprehension' ? isCorrect : 0);
    const applicationAttempts = (existing?.application_attempts || 0) + (d.sourceType === 'application' ? 1 : 0);
    const applicationCorrect = (existing?.application_correct || 0) + (d.sourceType === 'application' ? isCorrect : 0);
    const distinctDaysPracticed =
      (existing?.distinct_days_practiced || 0) + (existing?.last_practice_day === today ? 0 : 1);

    const state = evaluateMasteryState({
      totalAttempts,
      correctAttempts,
      recallAttempts,
      applicationAttempts,
      distinctDaysPracticed,
      lastOutcome: d.outcome,
    });

    if (existing) {
      await db.run(
        `UPDATE concept_mastery
         SET lesson_id = ?, category_id = ?, state = ?, total_attempts = ?, correct_attempts = ?,
             recall_attempts = ?, recall_correct = ?, application_attempts = ?, application_correct = ?,
             distinct_days_practiced = ?, last_practice_day = ?, last_evaluated_at = ?, updated_at = ?
         WHERE learner_id = ? AND concept_id = ?`,
        [
          d.lessonId,
          d.categoryId,
          state,
          totalAttempts,
          correctAttempts,
          recallAttempts,
          recallCorrect,
          applicationAttempts,
          applicationCorrect,
          distinctDaysPracticed,
          today,
          nowIso,
          nowIso,
          learnerId,
          d.conceptId,
        ]
      );
    } else {
      await db.run(
        `INSERT INTO concept_mastery
         (learner_id, concept_id, lesson_id, category_id, state, total_attempts, correct_attempts,
          recall_attempts, recall_correct, application_attempts, application_correct,
          distinct_days_practiced, last_practice_day, last_evaluated_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          learnerId,
          d.conceptId,
          d.lessonId,
          d.categoryId,
          state,
          totalAttempts,
          correctAttempts,
          recallAttempts,
          recallCorrect,
          applicationAttempts,
          applicationCorrect,
          distinctDaysPracticed,
          today,
          nowIso,
          nowIso,
        ]
      );
    }

    // Update modular spaced repetition queue
    const revItemId = d.itemId || d.conceptId;
    const existingRev = await db.get<{
      id: string;
      interval_days: number;
      ease_factor: number;
      repetitions: number;
    }>(
      'SELECT id, interval_days, ease_factor, repetitions FROM revision_queue WHERE learner_id = ? AND item_id = ? AND source_type = ?',
      [learnerId, revItemId, d.sourceType]
    );

    const nextRev = computeNextRevision({
      previousIntervalDays: existingRev?.interval_days || 1,
      previousEase: existingRev?.ease_factor || 2.5,
      previousRepetitions: existingRev?.repetitions || 0,
      outcome: d.outcome,
      now,
    });

    if (existingRev) {
      await db.run(
        `UPDATE revision_queue
         SET lesson_id = ?, due_at = ?, interval_days = ?, ease_factor = ?, repetitions = ?,
             last_outcome = ?, priority = ?, updated_at = ?
         WHERE id = ?`,
        [
          d.lessonId,
          nextRev.dueAt,
          nextRev.intervalDays,
          nextRev.easeFactor,
          nextRev.repetitions,
          d.outcome,
          nextRev.priority,
          nowIso,
          existingRev.id,
        ]
      );
    } else {
      await db.run(
        `INSERT INTO revision_queue
         (id, learner_id, item_id, lesson_id, source_type, due_at, interval_days, ease_factor,
          repetitions, last_outcome, priority, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          newId('rev'),
          learnerId,
          revItemId,
          d.lessonId,
          d.sourceType,
          nextRev.dueAt,
          nextRev.intervalDays,
          nextRev.easeFactor,
          nextRev.repetitions,
          d.outcome,
          nextRev.priority,
          nowIso,
        ]
      );
    }

    res.json({ ok: true, conceptId: d.conceptId, state, totalAttempts, correctAttempts, nextRevision: nextRev });
  });

  // Check game/arena eligibility (supports optional opponentLearnerId for multiplayer intersection)
  router.post('/eligibility', async (req: LearnerRequest, res: Response) => {
    const schema = z.object({
      lessonIds: z.array(z.string().min(1).max(80)).min(1).max(200),
      opponentLearnerId: z.string().min(1).max(80).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid eligibility request' });
      return;
    }

    const learnerId = req.learner!.sub;
    const myRows = await db.all<{ lesson_id: string }>(
      "SELECT lesson_id FROM lesson_progress WHERE learner_id = ? AND status = 'completed'",
      [learnerId]
    );
    let oppIds: string[] | undefined;
    if (parsed.data.opponentLearnerId) {
      const oppRows = await db.all<{ lesson_id: string }>(
        "SELECT lesson_id FROM lesson_progress WHERE learner_id = ? AND status = 'completed'",
        [parsed.data.opponentLearnerId]
      );
      oppIds = oppRows.map((r) => r.lesson_id);
    }

    const result = computeEligibleLessons({
      requestedLessonIds: parsed.data.lessonIds,
      completedOrReadLessonIds: myRows.map((r) => r.lesson_id),
      opponentLessonIds: oppIds,
    });

    res.json(result);
  });

  // Record arena/game result — STRICTLY isolated from lesson completion and concept mastery
  router.post('/arena/result', async (req: LearnerRequest, res: Response) => {
    const parsed = arenaResultSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid arena result payload', details: parsed.error.flatten() });
      return;
    }
    const learnerId = req.learner!.sub;
    const d = parsed.data;
    if (d.correctAnswers > d.totalQuestions) {
      res.status(400).json({ error: 'correctAnswers cannot exceed totalQuestions' });
      return;
    }

    // Enforce reading unlock rule server-side: reject testing unread lessons
    const completedRows = await db.all<{ lesson_id: string }>(
      "SELECT lesson_id FROM lesson_progress WHERE learner_id = ? AND status = 'completed'",
      [learnerId]
    );
    const eligibility = computeEligibleLessons({
      requestedLessonIds: d.lessonIds,
      completedOrReadLessonIds: completedRows.map((r) => r.lesson_id),
    });
    if (eligibility.blocked.length > 0) {
      res.status(403).json({
        error: 'Arena contains unread or locked lessons',
        blockedLessonIds: eligibility.blocked,
      });
      return;
    }

    const id = newId('arn');
    const now = new Date().toISOString();
    await db.run(
      `INSERT INTO arena_results
       (id, learner_id, mode, lesson_ids_json, score, total_questions, correct_answers,
        duration_seconds, is_competitive, played_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        learnerId,
        d.mode,
        JSON.stringify(d.lessonIds),
        d.score,
        d.totalQuestions,
        d.correctAnswers,
        d.durationSeconds,
        d.isCompetitive || d.mode === 'multiplayer_1v1' ? 1 : 0,
        now,
      ]
    );

    res.status(201).json({ ok: true, id, playedAt: now, isolatedFromMastery: true });
  });

  // Real computed analytics from stored learner activity only
  router.get('/analytics', async (req: LearnerRequest, res: Response) => {
    const learnerId = req.learner!.sub;
    const progressRows = await db.all<{
      category_id: string;
      status: string;
      reading_seconds: number;
      completed_at: string | null;
    }>('SELECT category_id, status, reading_seconds, completed_at FROM lesson_progress WHERE learner_id = ?', [learnerId]);

    const masteryRows = await db.all<{
      category_id: string;
      state: string;
      total_attempts: number;
      correct_attempts: number;
      recall_attempts: number;
      recall_correct: number;
      application_attempts: number;
      application_correct: number;
    }>(
      `SELECT category_id, state, total_attempts, correct_attempts, recall_attempts, recall_correct,
              application_attempts, application_correct
       FROM concept_mastery WHERE learner_id = ?`,
      [learnerId]
    );

    const revCountRow = await db.get<{ cnt: number }>(
      'SELECT COUNT(*) as cnt FROM revision_queue WHERE learner_id = ? AND due_at <= ?',
      [learnerId, new Date().toISOString()]
    );

    const completedLessons = progressRows.filter((r) => r.status === 'completed').length;
    const totalReadingSeconds = progressRows.reduce((acc, r) => acc + (Number(r.reading_seconds) || 0), 0);

    const stateCounts: Record<MasteryState, number> = {
      not_started: 0,
      learning: 0,
      needs_revision: 0,
      understood: 0,
      mastered: 0,
    };
    let totalAttempts = 0;
    let totalCorrect = 0;
    let recallAttempts = 0;
    let recallCorrect = 0;
    let appAttempts = 0;
    let appCorrect = 0;

    for (const m of masteryRows) {
      if (m.state in stateCounts) stateCounts[m.state as MasteryState] += 1;
      totalAttempts += Number(m.total_attempts) || 0;
      totalCorrect += Number(m.correct_attempts) || 0;
      recallAttempts += Number(m.recall_attempts) || 0;
      recallCorrect += Number(m.recall_correct) || 0;
      appAttempts += Number(m.application_attempts) || 0;
      appCorrect += Number(m.application_correct) || 0;
    }

    res.json({
      reading: {
        lessonsCompleted: completedLessons,
        lessonsInProgress: progressRows.filter((r) => r.status === 'reading').length,
        totalReadingSeconds,
      },
      mastery: {
        stateCounts,
        overallAccuracy: totalAttempts > 0 ? Number(((totalCorrect / totalAttempts) * 100).toFixed(1)) : null,
        recallAccuracy: recallAttempts > 0 ? Number(((recallCorrect / recallAttempts) * 100).toFixed(1)) : null,
        applicationAccuracy: appAttempts > 0 ? Number(((appCorrect / appAttempts) * 100).toFixed(1)) : null,
        conceptsNeedingRevision: stateCounts.needs_revision,
      },
      revisionDueCount: Number(revCountRow?.cnt || 0),
    });
  });

  // Phase 7: Multiplayer shared eligible content pool (only mutually completed lessons)
  router.post('/multiplayer/shared-pool', async (req: LearnerRequest, res: Response) => {
    const schema = z.object({ opponentLearnerId: z.string().min(1).max(80) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid opponentLearnerId' });
      return;
    }
    const learnerId = req.learner!.sub;
    const oppId = parsed.data.opponentLearnerId;

    const myRows = await db.all<{ lesson_id: string }>(
      "SELECT lesson_id FROM lesson_progress WHERE learner_id = ? AND status = 'completed'",
      [learnerId]
    );
    const oppRows = await db.all<{ lesson_id: string }>(
      "SELECT lesson_id FROM lesson_progress WHERE learner_id = ? AND status = 'completed'",
      [oppId]
    );
    const myIds = myRows.map((r) => r.lesson_id);
    const oppIds = oppRows.map((r) => r.lesson_id);
    const oppSet = new Set(oppIds);
    const sharedLessonIds = myIds.filter((id) => oppSet.has(id)).sort();

    res.json({
      canBattle: sharedLessonIds.length > 0,
      sharedLessonIds,
      myCompletedCount: myIds.length,
      opponentCompletedCount: oppIds.length,
    });
  });

  // Phase 7: Competitive leaderboard strictly isolated from concept mastery (no emails exposed)
  router.get('/multiplayer/leaderboard', async (req: LearnerRequest, res: Response) => {
    const mode = typeof req.query.mode === 'string' ? req.query.mode : '';
    const rows = mode
      ? await db.all<{ learner_id: string; full_name: string; total_score: number; matches: number }>(
          `SELECT ar.learner_id, l.full_name, SUM(ar.score) AS total_score, COUNT(*) AS matches
           FROM arena_results ar
           JOIN learners l ON l.id = ar.learner_id
           WHERE ar.is_competitive = 1 AND ar.mode = ?
           GROUP BY ar.learner_id, l.full_name
           ORDER BY total_score DESC
           LIMIT 25`,
          [mode]
        )
      : await db.all<{ learner_id: string; full_name: string; total_score: number; matches: number }>(
          `SELECT ar.learner_id, l.full_name, SUM(ar.score) AS total_score, COUNT(*) AS matches
           FROM arena_results ar
           JOIN learners l ON l.id = ar.learner_id
           WHERE ar.is_competitive = 1
           GROUP BY ar.learner_id, l.full_name
           ORDER BY total_score DESC
           LIMIT 25`
        );

    res.json({
      leaderboard: rows.map((r, i) => ({
        rank: i + 1,
        learnerId: r.learner_id,
        displayName: r.full_name,
        totalScore: Number(r.total_score) || 0,
        matches: Number(r.matches) || 0,
      })),
      isolatedFromMastery: true,
    });
  });

  return router;
}
