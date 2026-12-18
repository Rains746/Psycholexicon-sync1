import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { createDatabase } from '../db/database';
import jwt from 'jsonwebtoken';
import { env } from '../config/env';
import { createApp } from '../app';
import {
  evaluateMasteryState,
  computeNextRevision,
  computeEligibleLessons,
} from '../routes/learningEngine';

describe('Learning Engine Pure Rules', () => {
  it('never marks mastery from a single correct answer', () => {
    const state = evaluateMasteryState({
      totalAttempts: 1,
      correctAttempts: 1,
      recallAttempts: 1,
      applicationAttempts: 0,
      distinctDaysPracticed: 1,
      lastOutcome: 'correct',
    });
    expect(state).toBe('learning');
  });

  it('marks understood after repeated high accuracy and mastered only across multiple days with recall/application', () => {
    expect(
      evaluateMasteryState({
        totalAttempts: 2,
        correctAttempts: 2,
        recallAttempts: 0,
        applicationAttempts: 0,
        distinctDaysPracticed: 1,
        lastOutcome: 'correct',
      })
    ).toBe('understood');

    expect(
      evaluateMasteryState({
        totalAttempts: 4,
        correctAttempts: 4,
        recallAttempts: 1,
        applicationAttempts: 0,
        distinctDaysPracticed: 2,
        lastOutcome: 'correct',
      })
    ).toBe('mastered');
  });

  it('demotes to needs_revision on incorrect answer', () => {
    expect(
      evaluateMasteryState({
        totalAttempts: 5,
        correctAttempts: 4,
        recallAttempts: 2,
        applicationAttempts: 1,
        distinctDaysPracticed: 3,
        lastOutcome: 'incorrect',
      })
    ).toBe('needs_revision');
  });

  it('schedules spaced revision intervals deterministically', () => {
    const base = new Date('2026-12-18T00:00:00.000Z');
    const miss = computeNextRevision({
      previousIntervalDays: 6,
      previousEase: 2.5,
      previousRepetitions: 3,
      outcome: 'incorrect',
      now: base,
    });
    expect(miss.intervalDays).toBe(1);
    expect(miss.repetitions).toBe(0);
    expect(miss.priority).toBe(90);

    const hit1 = computeNextRevision({
      previousIntervalDays: 1,
      previousEase: 2.5,
      previousRepetitions: 0,
      outcome: 'correct',
      now: base,
    });
    expect(hit1.intervalDays).toBe(1);
    expect(hit1.repetitions).toBe(1);

    const hit2 = computeNextRevision({
      previousIntervalDays: hit1.intervalDays,
      previousEase: hit1.easeFactor,
      previousRepetitions: hit1.repetitions,
      outcome: 'correct',
      now: base,
    });
    expect(hit2.intervalDays).toBe(3);
  });

  it('blocks unread lessons and intersects mutually eligible lessons for multiplayer', () => {
    const res = computeEligibleLessons({
      requestedLessonIds: ['cat_01_u01_p01', 'cat_01_u01_p02', 'cat_02_u01_p01'],
      completedOrReadLessonIds: ['cat_01_u01_p01', 'cat_01_u01_p02'],
      opponentLessonIds: ['cat_01_u01_p01', 'cat_03_u01_p01'],
    });
    expect(res.eligible).toEqual(['cat_01_u01_p01']);
    expect(res.blocked).toEqual(['cat_01_u01_p02', 'cat_02_u01_p01']);
  });
});

describe('Learning Engine API Integration', () => {
  let app: ReturnType<typeof createApp>;
  let learnerToken: string;

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    const db = await createDatabase(':memory:');
    app = createApp(db);

    const now = new Date().toISOString();
    await db.run(
      `INSERT INTO learners (id, email, full_name, auth_provider, email_verified, plan, created_at, updated_at)
       VALUES (?, ?, ?, 'email', 1, 'free_trial', ?, ?)`,
      ['lrn_qa_1', 'trainer-qa@psycholexicon.app', 'Trainer QA', now, now]
    );
    learnerToken = jwt.sign(
      { sub: 'lrn_qa_1', email: 'trainer-qa@psycholexicon.app', fullName: 'Trainer QA', role: 'LEARNER' },
      env.jwtSecret,
      { expiresIn: '1h' }
    );
  });

  it('saves calibration, reading progress, rejects unread arena, and isolates competitive scores from mastery', async () => {
    // 1. Calibration
    const cal = await request(app)
      .post('/api/v1/learner/learning/calibration')
      .set('Authorization', `Bearer ${learnerToken}`)
      .send({
        goal: 'exam',
        knowledgeLevel: 'beginner',
        readingStaminaMin: 15,
        studyFrequencyDays: 5,
        mainDifficulty: 'mcqs',
        preferredDurationMin: 15,
        activeLessonId: 'cat_01_u01_p01',
        activePathway: ['cat_01_u01_p01', 'cat_01_u01_p02'],
      });
    expect(cal.status).toBe(200);
    expect(cal.body.calibrationVersion).toBe(1);

    // 2. Arena blocked before reading
    const blockedArena = await request(app)
      .post('/api/v1/learner/learning/arena/result')
      .set('Authorization', `Bearer ${learnerToken}`)
      .send({
        mode: 'exam',
        lessonIds: ['cat_01_u01_p01'],
        score: 100,
        totalQuestions: 5,
        correctAnswers: 5,
      });
    expect(blockedArena.status).toBe(403);
    expect(blockedArena.body.blockedLessonIds).toEqual(['cat_01_u01_p01']);

    // 3. Complete reading lesson
    const prog = await request(app)
      .post('/api/v1/learner/learning/progress')
      .set('Authorization', `Bearer ${learnerToken}`)
      .send({
        lessonId: 'cat_01_u01_p01',
        categoryId: 'cat_01',
        status: 'completed',
        scrollPct: 100,
        paragraphIdx: 12,
        readingSecondsDelta: 420,
        incrementSession: true,
      });
    expect(prog.status).toBe(200);
    expect(prog.body.status).toBe('completed');

    // 4. Recalibration preserves completed progress
    const recal = await request(app)
      .post('/api/v1/learner/learning/calibration')
      .set('Authorization', `Bearer ${learnerToken}`)
      .send({
        goal: 'clinical',
        knowledgeLevel: 'intermediate',
        readingStaminaMin: 20,
        studyFrequencyDays: 4,
        mainDifficulty: 'application',
        preferredDurationMin: 20,
        activeLessonId: 'cat_01_u01_p02',
      });
    expect(recal.status).toBe(200);
    expect(recal.body.calibrationVersion).toBe(2);

    const state = await request(app)
      .get('/api/v1/learner/learning/state')
      .set('Authorization', `Bearer ${learnerToken}`);
    expect(state.status).toBe(200);
    expect(state.body.lessonProgress.length).toBe(1);
    expect(state.body.lessonProgress[0].status).toBe('completed');

    // 5. Competitive arena result allowed after reading, isolated from mastery
    const arena = await request(app)
      .post('/api/v1/learner/learning/arena/result')
      .set('Authorization', `Bearer ${learnerToken}`)
      .send({
        mode: 'multiplayer_1v1',
        lessonIds: ['cat_01_u01_p01'],
        score: 250,
        totalQuestions: 5,
        correctAnswers: 5,
        isCompetitive: true,
      });
    expect(arena.status).toBe(201);
    expect(arena.body.isolatedFromMastery).toBe(true);

    // 6. Mastery stays empty until evidence attempt is logged
    const analytics = await request(app)
      .get('/api/v1/learner/learning/analytics')
      .set('Authorization', `Bearer ${learnerToken}`);
    expect(analytics.status).toBe(200);
    expect(analytics.body.reading.lessonsCompleted).toBe(1);
    expect(analytics.body.mastery.stateCounts.mastered).toBe(0);
    expect(analytics.body.mastery.overallAccuracy).toBeNull();

    // 7. Single attempt -> learning, not mastered
    const attempt = await request(app)
      .post('/api/v1/learner/learning/mastery/attempt')
      .set('Authorization', `Bearer ${learnerToken}`)
      .send({
        conceptId: 'cat_01_u01_p01_c1',
        lessonId: 'cat_01_u01_p01',
        categoryId: 'cat_01',
        sourceType: 'comprehension',
        outcome: 'correct',
      });
    expect(attempt.status).toBe(200);
    expect(attempt.body.state).toBe('learning');
  });

  it('rejects learner tokens on admin endpoints and protects unread mastery', async () => {
    const admin = await request(app).get('/api/v1/auth/me').set('Authorization', `Bearer ${learnerToken}`);
    expect(admin.status).toBe(403);
    const attempt = await request(app).post('/api/v1/learner/learning/mastery/attempt')
      .set('Authorization', `Bearer ${learnerToken}`).send({
        conceptId:'unread_concept', lessonId:'cat_99_u01_p01', categoryId:'cat_99',
        sourceType:'concept', outcome:'correct'
      });
    expect(attempt.status).toBe(409);
  });

  it('preserves completed state and cumulative reading time for concurrent writes', async () => {
    const payload = { lessonId:'cat_01_u01_p02', categoryId:'cat_01', paragraphIdx:0,
      readingSecondsDelta:10, scrollPct:20, status:'reading' };
    const send = (data: object) => request(app).post('/api/v1/learner/learning/progress')
      .set('Authorization', `Bearer ${learnerToken}`).send(data);
    const first = await send({...payload, status:'completed', scrollPct:100});
    expect(first.status).toBe(200);
    const results = await Promise.all([send(payload), send(payload)]);
    expect(results.every(r => r.status === 200)).toBe(true);
    const state = await request(app).get('/api/v1/learner/learning/state').set('Authorization', `Bearer ${learnerToken}`);
    const row = state.body.lessonProgress.find((r: { lesson_id:string }) => r.lesson_id === payload.lessonId);
    expect(row).toMatchObject({ status:'completed', reading_seconds:30, scroll_pct:100 });
  });

  it('computes shared multiplayer lesson pool and serves competitive leaderboard without emails', async () => {
    const shared = await request(app)
      .post('/api/v1/learner/learning/multiplayer/shared-pool')
      .set('Authorization', `Bearer ${learnerToken}`)
      .send({ opponentLearnerId: 'lrn_opp_none' });
    expect(shared.status).toBe(200);
    expect(shared.body.canBattle).toBe(false);
    expect(shared.body.sharedLessonIds).toEqual([]);

    const lb = await request(app)
      .get('/api/v1/learner/learning/multiplayer/leaderboard')
      .set('Authorization', `Bearer ${learnerToken}`);
    expect(lb.status).toBe(200);
    expect(lb.body.isolatedFromMastery).toBe(true);
    expect(lb.body.leaderboard.length).toBeGreaterThanOrEqual(1);
    expect(lb.body.leaderboard[0].displayName).toBe('Trainer QA');
    expect(lb.body.leaderboard[0].email).toBeUndefined();
  });
});
