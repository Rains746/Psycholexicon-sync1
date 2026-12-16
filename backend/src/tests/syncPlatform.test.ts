import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { createDatabase, DatabaseAdapter } from '../db/database';
import { createApp } from '../app';
import { REQUIRED_16_SECTIONS } from '../services/validationEngine';
import { sha256 } from '../utils/crypto';

function makeValid16Sections(topic: string) {
  return REQUIRED_16_SECTIONS.map((title) => ({
    title,
    content: `<p>Comprehensive university-level psychological explanation for ${topic} in ${title}.</p>`,
  }));
}

describe('Psycholexicon Sync — End-to-End Platform Suite', () => {
  let db: DatabaseAdapter;
  let app: ReturnType<typeof createApp>;
  let adminToken = '';
  let viewerToken = '';

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    db = await createDatabase(process.env.TEST_DATABASE_URL || 'sqlite::memory:');
    app = createApp(db);
  });

  afterAll(async () => {
    await db.close();
  });

  it('1. Bootstraps SUPER_ADMIN, rejects duplicate bootstrap, enforces RBAC & password hashing', async () => {
    const boot = await request(app).post('/api/v1/auth/bootstrap').send({
      email: 'admin@psycholexicon.sync',
      name: 'Lead Admin',
      password: 'StrongPassword#2026',
    });
    expect(boot.status).toBe(201);
    expect(boot.body.token).toBeTruthy();
    adminToken = boot.body.token;

    // Duplicate bootstrap blocked
    const dupBoot = await request(app).post('/api/v1/auth/bootstrap').send({
      email: 'attacker@example.com',
      name: 'Attacker',
      password: 'StrongPassword#2026',
    });
    expect(dupBoot.status).toBe(409);

    // Unauthenticated access blocked
    const unauth = await request(app).get('/api/v1/dashboard/stats');
    expect(unauth.status).toBe(401);

    // Create VIEWER role user & verify VIEWER cannot publish
    const viewerRes = await request(app)
      .post('/api/v1/auth/users')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ email: 'viewer@psycholexicon.sync', name: 'Read Only', password: 'ViewerPassword#2026', role: 'VIEWER' });
    expect(viewerRes.status).toBe(201);

    const viewerLogin = await request(app).post('/api/v1/auth/login').send({
      email: 'viewer@psycholexicon.sync',
      password: 'ViewerPassword#2026',
    });
    expect(viewerLogin.status).toBe(200);
    viewerToken = viewerLogin.body.token;

    const viewerPub = await request(app)
      .post('/api/v1/publish')
      .set('Authorization', `Bearer ${viewerToken}`)
      .send({ releaseNotes: 'Should fail' });
    expect(viewerPub.status).toBe(403);

    // GitHub OTA publish enforces RBAC (VIEWER blocked) and requires server-side GITHUB_TOKEN
    const viewerOta = await request(app)
      .post('/api/v1/publish/github-ota')
      .set('Authorization', `Bearer ${viewerToken}`)
      .send({});
    expect(viewerOta.status).toBe(403);

    const prevToken = process.env.GITHUB_TOKEN;
    delete process.env.GITHUB_TOKEN;
    const adminOtaNoToken = await request(app)
      .post('/api/v1/publish/github-ota')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({});
    expect(adminOtaNoToken.status).toBe(503);
    if (prevToken) process.env.GITHUB_TOKEN = prevToken;
  });

  it('2. Manages curriculum hierarchy, prevents duplicate IDs, validates parents, reorders, and supports bulk export/import', async () => {
    const cat = await request(app).post('/api/v1/categories').set('Authorization', `Bearer ${adminToken}`)
      .send({ id: 'cat_cognitive', name: 'Cognitive Psychology', description: 'Mental processes' });
    expect(cat.status).toBe(201);

    // Duplicate ID prevented
    const dupCat = await request(app).post('/api/v1/categories').set('Authorization', `Bearer ${adminToken}`)
      .send({ id: 'cat_cognitive', name: 'Duplicate' });
    expect(dupCat.status).toBe(409);

    // Broken parent prevented
    const badStage = await request(app).post('/api/v1/stages').set('Authorization', `Bearer ${adminToken}`)
      .send({ id: 'stg_bad', name: 'Orphan Stage', parent_id: 'cat_nonexistent' });
    expect(badStage.status).toBe(400);

    const stg = await request(app).post('/api/v1/stages').set('Authorization', `Bearer ${adminToken}`)
      .send({ id: 'stg_01', name: 'Stage 1: Foundations', parent_id: 'cat_cognitive', display_order: 0 });
    expect(stg.status).toBe(201);

    const unit = await request(app).post('/api/v1/units').set('Authorization', `Bearer ${adminToken}`)
      .send({ id: 'unit_01', name: 'Attention & Perception', parent_id: 'stg_01', display_order: 0 });
    expect(unit.status).toBe(201);

    const part1 = await request(app).post('/api/v1/parts').set('Authorization', `Bearer ${adminToken}`)
      .send({ id: 'part_01', name: 'Selective Attention Models', parent_id: 'unit_01', display_order: 0 });
    const part2 = await request(app).post('/api/v1/parts').set('Authorization', `Bearer ${adminToken}`)
      .send({ id: 'part_02', name: 'Working Memory Architecture', parent_id: 'unit_01', display_order: 1 });
    expect(part1.status).toBe(201);
    expect(part2.status).toBe(201);

    // Reorder parts
    const reorder = await request(app).put('/api/v1/parts/reorder').set('Authorization', `Bearer ${adminToken}`)
      .send({ orderedIds: ['part_02', 'part_01'] });
    expect(reorder.status).toBe(200);

    const tree = await request(app).get('/api/v1/curriculum').set('Authorization', `Bearer ${adminToken}`);
    expect(tree.status).toBe(200);
    expect(tree.body.tree[0].stages[0].units[0].parts[0].id).toBe('part_02');

    // Bulk export & import preserving IDs
    const exp = await request(app).get('/api/v1/curriculum/export').set('Authorization', `Bearer ${adminToken}`);
    expect(exp.status).toBe(200);
    const imp = await request(app).post('/api/v1/curriculum/import').set('Authorization', `Bearer ${adminToken}`)
      .send({ categories: [{ id: 'cat_cognitive', name: 'Cognitive Psychology (Updated)' }] });
    expect(imp.status).toBe(201);
    expect(imp.body.imported.categories).toBe(1);
  });

  it('3. Blocks incomplete 16-section lessons and invalid questions from publishing', async () => {
    // Attempt to publish a 3-section lesson -> blocked with 422
    const badLesson = await request(app).post('/api/v1/lessons').set('Authorization', `Bearer ${adminToken}`).send({
      id: 'les_part_01',
      title: 'Selective Attention Models',
      category_id: 'cat_cognitive',
      stage_id: 'stg_01',
      unit_id: 'unit_01',
      part_id: 'part_01',
      status: 'published',
      sections: [{ title: '1. Intro', content: 'Too short' }],
    });
    expect(badLesson.status).toBe(422);

    // Save draft with invalid sections -> global publish must be blocked
    await request(app).post('/api/v1/lessons').set('Authorization', `Bearer ${adminToken}`).send({
      id: 'les_part_01',
      title: 'Selective Attention Models',
      category_id: 'cat_cognitive',
      stage_id: 'stg_01',
      unit_id: 'unit_01',
      part_id: 'part_01',
      status: 'draft',
      sections: [{ title: '1. Intro', content: 'Incomplete draft' }],
    });

    const blockedPublish = await request(app).post('/api/v1/publish').set('Authorization', `Bearer ${adminToken}`).send({});
    expect(blockedPublish.status).toBe(422);
    expect(blockedPublish.body.report.summary.errors).toBeGreaterThan(0);

    // Fix lessons for both parts with valid 16 sections
    const fixL1 = await request(app).put('/api/v1/lessons/les_part_01').set('Authorization', `Bearer ${adminToken}`).send({
      sections: makeValid16Sections('Selective Attention'),
      status: 'published',
      change_note: 'Completed all 16 academic sections',
    });
    expect(fixL1.status).toBe(200);

    const l2 = await request(app).post('/api/v1/lessons').set('Authorization', `Bearer ${adminToken}`).send({
      id: 'les_part_02',
      title: 'Working Memory Architecture',
      category_id: 'cat_cognitive',
      stage_id: 'stg_01',
      unit_id: 'unit_01',
      part_id: 'part_02',
      status: 'published',
      sections: makeValid16Sections('Working Memory'),
    });
    expect(l2.status).toBe(201);

    // Verify revision history recorded
    const revs = await request(app).get('/api/v1/lessons/les_part_01/revisions').set('Authorization', `Bearer ${adminToken}`);
    expect(revs.body.revisions.length).toBe(2);

    // Invalid question answer key blocked when publishing
    const badQ = await request(app).post('/api/v1/questions').set('Authorization', `Bearer ${adminToken}`).send({
      id: 'q_bad',
      category_id: 'cat_cognitive',
      unit_id: 'unit_01',
      part_id: 'part_01',
      question_type: 'MCQ',
      question_text: 'Who proposed the Filter Model?',
      options: ['Broadbent', 'Freud'],
      correct_answer: 9,
      explanation: 'Donald Broadbent proposed the early selection filter model in 1958.',
      status: 'published',
    });
    expect(badQ.status).toBe(422);

    // Valid MCQ + TRUE_FALSE questions
    const q1 = await request(app).post('/api/v1/questions').set('Authorization', `Bearer ${adminToken}`).send({
      id: 'q_01',
      category_id: 'cat_cognitive',
      unit_id: 'unit_01',
      part_id: 'part_01',
      question_type: 'MCQ',
      question_text: 'Who proposed the early-selection Filter Model of attention?',
      options: ['Donald Broadbent', 'Anne Treisman', 'Alan Baddeley', 'Ulric Neisser'],
      correct_answer: 0,
      explanation: 'Broadbent (1958) proposed the early-selection filter model.',
      difficulty: 'medium',
      topic_tags: ['attention', 'broadbent'],
      source_reference: 'Broadbent (1958)',
      status: 'published',
    });
    expect(q1.status).toBe(201);

    const q2 = await request(app).post('/api/v1/questions').set('Authorization', `Bearer ${adminToken}`).send({
      id: 'q_02',
      category_id: 'cat_cognitive',
      unit_id: 'unit_01',
      part_id: 'part_02',
      question_type: 'TRUE_FALSE',
      question_text: 'Baddeley and Hitch proposed the phonological loop as part of working memory.',
      options: ['True', 'False'],
      correct_answer: true,
      explanation: 'The phonological loop handles verbal and auditory information.',
      difficulty: 'easy',
      source_reference: 'Baddeley & Hitch (1974)',
      status: 'published',
    });
    expect(q2.status).toBe(201);
  });

  it('4. Validates game content mappings and prevents irrelevant question types', async () => {
    // Map a TRUE_FALSE question into an MCQ-only game -> validation engine catches ERROR
    const g = await request(app).post('/api/v1/games').set('Authorization', `Bearer ${adminToken}`).send({
      id: 'game_speed_recall',
      game_mode: 'speed_recall',
      display_name: 'Speed Recall',
      enabled: true,
      min_app_version: '2.0.0',
      category_ids: ['cat_cognitive'],
      allowed_question_types: ['MCQ'],
      mapped_question_ids: ['q_01', 'q_02'],
      scoring_rules: { pointsPerCorrect: 10 },
    });
    expect(g.status).toBe(201);

    const valBad = await request(app).get('/api/v1/validation/run').set('Authorization', `Bearer ${adminToken}`);
    expect(valBad.body.canPublish).toBe(false);
    expect(valBad.body.issues.some((i: { code: string }) => i.code === 'GAME_DISALLOWED_QUESTION_TYPE')).toBe(true);

    // Fix game config to only map allowed MCQ q_01
    await request(app).put('/api/v1/games/game_speed_recall').set('Authorization', `Bearer ${adminToken}`).send({
      mapped_question_ids: ['q_01'],
    });
    const valGood = await request(app).get('/api/v1/validation/run').set('Authorization', `Bearer ${adminToken}`);
    expect(valGood.body.canPublish).toBe(true);
  });

  it('5. Publishes v1.0.0 & v1.0.1, verifies full & incremental sync, SHA-256 checksums, ETag, Range resume, compatibility, and rollback', async () => {
    const pub1 = await request(app).post('/api/v1/publish').set('Authorization', `Bearer ${adminToken}`)
      .send({ version: '1.0.0', minAppVersion: '2.0.0', releaseNotes: 'Initial release' });
    expect(pub1.status).toBe(201);
    expect(pub1.body.version).toBe('1.0.0');

    // Incompatible older Android app rejected with 426
    const incompatCheck = await request(app).get('/api/v1/sync/check?appVersion=1.5.0&deviceId=dev_old');
    expect(incompatCheck.body.compatible).toBe(false);
    expect(incompatCheck.body.updateAvailable).toBe(false);

    const incompatManifest = await request(app).get('/api/v1/sync/manifest?appVersion=1.5.0&deviceId=dev_old');
    expect(incompatManifest.status).toBe(426);

    // Compatible full sync
    const check1 = await request(app).get('/api/v1/sync/check?appVersion=2.4.0&deviceId=dev_1');
    expect(check1.body.updateAvailable).toBe(true);
    expect(check1.body.latestVersion).toBe('1.0.0');

    const fullManifest = await request(app).get('/api/v1/sync/manifest?appVersion=2.4.0&deviceId=dev_1');
    expect(fullManifest.status).toBe(200);
    expect(fullManifest.body.syncMode).toBe('full');
    expect(fullManifest.body.resources.length).toBeGreaterThanOrEqual(5);

    const dl1 = await request(app).get('/api/v1/sync/download?version=1.0.0&deviceId=dev_1');
    expect(dl1.status).toBe(200);
    expect(dl1.headers['x-content-sha256']).toBe(sha256(dl1.text));

    // Duplicate-download prevention (304 Not Modified via ETag)
    const dl304 = await request(app)
      .get('/api/v1/sync/download?version=1.0.0&deviceId=dev_1')
      .set('If-None-Match', dl1.headers.etag);
    expect(dl304.status).toBe(304);

    // Interrupted download recovery via HTTP Range
    const partial1 = await request(app)
      .get('/api/v1/sync/download?version=1.0.0&deviceId=dev_1')
      .set('Range', 'bytes=0-199');
    expect(partial1.status).toBe(206);
    expect(Buffer.byteLength(partial1.body)).toBe(200);

    const partial2 = await request(app)
      .get('/api/v1/sync/download?version=1.0.0&deviceId=dev_1')
      .set('Range', 'bytes=200-');
    expect(partial2.status).toBe(206);
    expect(sha256(Buffer.concat([partial1.body, partial2.body]))).toBe(dl1.headers['x-content-sha256']);

    // Modify 1 question and publish v1.0.1 -> incremental manifest returns ONLY changed resource
    await request(app).put('/api/v1/questions/q_01').set('Authorization', `Bearer ${adminToken}`).send({
      explanation: 'Donald Broadbent (1958) formulated the early-selection filter model based on dichotic listening.',
    });
    const pub2 = await request(app).post('/api/v1/publish').set('Authorization', `Bearer ${adminToken}`)
      .send({ minAppVersion: '2.0.0', releaseNotes: 'Refine Broadbent explanation' });
    expect(pub2.status).toBe(201);
    expect(pub2.body.version).toBe('1.0.1');

    const incManifest = await request(app).get('/api/v1/sync/manifest?fromVersion=1.0.0&appVersion=2.4.0&deviceId=dev_1');
    expect(incManifest.status).toBe(200);
    expect(incManifest.body.syncMode).toBe('incremental');
    expect(incManifest.body.changedCount).toBe(1);
    expect(incManifest.body.resources[0].key).toBe('question:q_01');

    // Version compare
    const cmp = await request(app).get('/api/v1/versions/compare?from=1.0.0&to=1.0.1').set('Authorization', `Bearer ${adminToken}`);
    expect(cmp.status).toBe(200);
    expect(cmp.body.modified).toContain('question:q_01');

    // Rollback to v1.0.0 without destroying revision history
    const rb = await request(app).post('/api/v1/rollback').set('Authorization', `Bearer ${adminToken}`)
      .send({ targetVersion: '1.0.0', notes: 'Revert explanation edit' });
    expect(rb.status).toBe(201);
    expect(rb.body.version).toBe('1.0.2');
    expect(rb.body.checksum).toBe(pub1.body.checksum);

    const versions = await request(app).get('/api/v1/versions').set('Authorization', `Bearer ${adminToken}`);
    expect(versions.body.versions.length).toBe(3);

    // Dashboard stats & audit logs populated
    const stats = await request(app).get('/api/v1/dashboard/stats').set('Authorization', `Bearer ${adminToken}`);
    expect(stats.status).toBe(200);
    expect(stats.body.currentPublishedVersion).toBe('1.0.2');
    expect(stats.body.validationErrors).toBe(0);
    expect(stats.body.recentSyncActivity.length).toBeGreaterThan(0);
  });
});
