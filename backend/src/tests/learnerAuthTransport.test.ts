import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { createApp } from '../app';
import { createDatabase, DatabaseAdapter } from '../db/database';

vi.mock('../services/emailService', () => ({
  sendOtpEmail: async (_email: string, code: string) => ({ sent: false, provider: 'console', devPreviewCode: code }),
}));

describe('Learner authentication and synchronization contract', () => {
  let db: DatabaseAdapter;
  let app: ReturnType<typeof createApp>;
  beforeAll(async () => { db = await createDatabase(':memory:'); app = createApp(db); });
  afterAll(async () => { await db.close(); });
  it('accepts WebView preflight; registers, logs in, verifies OTP and synchronizes progress', async () => {
    const base = '/api/v1/learner';
    const preflight = await request(app).options(base + '/register').set('Origin', 'null')
      .set('Access-Control-Request-Method', 'POST').set('Access-Control-Request-Headers', 'content-type,authorization');
    expect(preflight.status).toBe(204);
    expect(preflight.headers['access-control-allow-origin']).toBe('*');
    const email = 'transport-qa@example.invalid';
    const password = 'Test-only-password-42';
    const reg = await request(app).post(base + '/register').send({ fullName: 'Transport QA', email, password });
    expect(reg.status).toBe(201);
    expect(reg.body.requiresOtp).toBe(true);
    expect((await request(app).post(base + '/login').send({ email, password: 'incorrect' })).status).toBe(401);
    const login = await request(app).post(base + '/login').send({ email, password });
    expect(login.body.requiresOtp).toBe(true);
    expect(login.status).toBe(200);
    const otp = await request(app).post(base + '/otp/send').send({ email, purpose: 'verify' });
    expect(otp.status).toBe(200);
    expect(otp.body.devPreviewCode).toMatch(/^\d{6}$/);
    const verify = await request(app).post(base + '/otp/verify').send({ email, purpose: 'verify', code: otp.body.devPreviewCode });
    expect(verify.status).toBe(200);
    const bearer = 'Bearer ' + verify.body.token;
    const me = await request(app).get(base + '/me').set('Authorization', bearer);
    expect(me.status).toBe(200);
    const save = await request(app).post(base + '/learning/progress').set('Authorization', bearer)
      .send({ lessonId: 'cat_01_u01_p01', categoryId: 'cat_01', status: 'reading', scrollPct: 20, paragraphIdx: 0, readingSecondsDelta: 10 });
    expect(save.status).toBe(200);
    const state = await request(app).get(base + '/learning/state').set('Authorization', bearer);
    expect(state.status).toBe(200);
    expect(state.body.lessonProgress).toEqual(expect.arrayContaining([expect.objectContaining({ lesson_id: 'cat_01_u01_p01', scroll_pct: 20 })]));
  });
});
