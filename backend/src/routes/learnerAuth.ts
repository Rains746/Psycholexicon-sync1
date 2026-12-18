import { Router, Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { DatabaseAdapter } from '../db/database';
import { env } from '../config/env';
import { hashPassword, newId, sha256, verifyPassword } from '../utils/crypto';
import { sendOtpEmail } from '../services/emailService';

type OtpPurpose = 'verify' | 'reset' | 'google';

interface LearnerRow {
  id: string;
  email: string;
  full_name: string;
  password_hash: string | null;
  password_salt: string | null;
  auth_provider: string;
  email_verified: number;
  plan: string;
  created_at: string;
  updated_at: string;
}

interface LearnerJwtPayload {
  sub: string;
  email: string;
  fullName: string;
  role: 'LEARNER';
}

const registerSchema = z.object({
  fullName: z.string().trim().min(2).max(100),
  email: z.string().trim().email(),
  password: z.string().min(6).max(128),
});

const loginSchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(1).max(128),
});

const googleStartSchema = z.object({
  email: z.string().trim().email(),
  fullName: z.string().trim().min(1).max(100).optional(),
  idToken: z.string().optional(),
});

const otpSendSchema = z.object({
  email: z.string().trim().email(),
  purpose: z.enum(['verify', 'reset', 'google']).default('verify'),
});

const otpVerifySchema = z.object({
  email: z.string().trim().email(),
  code: z.string().trim().regex(/^\d{6}$/, 'OTP must be 6 digits'),
  purpose: z.enum(['verify', 'reset', 'google']).default('verify'),
});

const forgotSchema = z.object({
  email: z.string().trim().email(),
});

const resetSchema = z.object({
  email: z.string().trim().email(),
  code: z.string().trim().regex(/^\d{6}$/, 'OTP must be 6 digits'),
  newPassword: z.string().min(6).max(128),
});

const planSchema = z.object({
  plan: z.enum(['free_trial', 'upgrade_selected']),
});

function toPublicLearner(row: LearnerRow) {
  return {
    id: row.id,
    email: row.email,
    fullName: row.full_name,
    authProvider: row.auth_provider,
    emailVerified: Boolean(row.email_verified),
    plan: row.plan,
    createdAt: row.created_at,
  };
}

function signLearnerToken(row: LearnerRow): string {
  const payload: LearnerJwtPayload = {
    sub: row.id,
    email: row.email,
    fullName: row.full_name,
    role: 'LEARNER',
  };
  return jwt.sign(payload, env.jwtSecret, { expiresIn: '30d' });
}

function hashOtp(email: string, purpose: OtpPurpose, code: string): string {
  return sha256(`${env.jwtSecret}:${email.toLowerCase()}:${purpose}:${code}`);
}

function safeEqualHex(aHex: string, bHex: string): boolean {
  const a = Buffer.from(aHex, 'hex');
  const b = Buffer.from(bHex, 'hex');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

async function issueOtp(db: DatabaseAdapter, email: string, purpose: OtpPurpose) {
  const normalized = email.toLowerCase();
  const code = String(crypto.randomInt(100000, 1000000));
  const now = new Date();
  const expiresAt = new Date(now.getTime() + 10 * 60 * 1000).toISOString();

  // Invalidate prior unconsumed OTPs for the same email + purpose
  await db.run(
    'UPDATE learner_otps SET consumed = 1 WHERE email = ? AND purpose = ? AND consumed = 0',
    [normalized, purpose]
  );

  await db.run(
    `INSERT INTO learner_otps (id, email, purpose, code_hash, expires_at, attempts, consumed, created_at)
     VALUES (?, ?, ?, ?, ?, 0, 0, ?)`,
    [newId('otp'), normalized, purpose, hashOtp(normalized, purpose, code), expiresAt, now.toISOString()]
  );

  return sendOtpEmail(normalized, code, purpose);
}

async function consumeOtp(
  db: DatabaseAdapter,
  email: string,
  purpose: OtpPurpose,
  code: string
): Promise<{ ok: true } | { ok: false; error: string }> {
  const normalized = email.toLowerCase();
  const row = await db.get<{
    id: string;
    code_hash: string;
    expires_at: string;
    attempts: number;
    consumed: number;
  }>(
    `SELECT id, code_hash, expires_at, attempts, consumed
     FROM learner_otps
     WHERE email = ? AND purpose = ? AND consumed = 0
     ORDER BY created_at DESC
     LIMIT 1`,
    [normalized, purpose]
  );

  if (!row) return { ok: false, error: 'No active OTP found. Please request a new code.' };
  if (new Date(row.expires_at).getTime() < Date.now()) {
    await db.run('UPDATE learner_otps SET consumed = 1 WHERE id = ?', [row.id]);
    return { ok: false, error: 'This OTP has expired. Please request a new code.' };
  }
  if (Number(row.attempts) >= 5) {
    await db.run('UPDATE learner_otps SET consumed = 1 WHERE id = ?', [row.id]);
    return { ok: false, error: 'Too many invalid attempts. Please request a new code.' };
  }

  const candidateHash = hashOtp(normalized, purpose, code);
  if (!safeEqualHex(candidateHash, row.code_hash)) {
    await db.run('UPDATE learner_otps SET attempts = attempts + 1 WHERE id = ?', [row.id]);
    return { ok: false, error: 'Invalid OTP code. Please try again.' };
  }

  await db.run('UPDATE learner_otps SET consumed = 1 WHERE id = ?', [row.id]);
  return { ok: true };
}

function requireLearnerAuth(req: Request, res: Response, next: NextFunction): void {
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
    (req as Request & { learner?: LearnerJwtPayload }).learner = decoded;
    next();
  } catch {
    res.status(401).json({ error: 'Invalid or expired learner token' });
  }
}

export function createLearnerAuthRouter(db: DatabaseAdapter): Router {
  const router = Router();

  // Register new learner account
  router.post('/register', async (req, res, next) => {
    try {
      const parsed = registerSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Enter a valid full name, email, and password (min 6 chars).' });
        return;
      }
      const email = parsed.data.email.toLowerCase();
      const existing = await db.get<LearnerRow>('SELECT * FROM learners WHERE email = ?', [email]);
      if (existing) {
        res.status(409).json({ error: 'An account with this email already exists. Please sign in.' });
        return;
      }

      const { hash, salt } = hashPassword(parsed.data.password);
      const now = new Date().toISOString();
      const id = newId('lrn');
      await db.run(
        `INSERT INTO learners (id, email, full_name, password_hash, password_salt, auth_provider, email_verified, plan, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'email', 0, 'free_trial', ?, ?)`,
        [id, email, parsed.data.fullName, hash, salt, now, now]
      );

      res.status(201).json({
        ok: true,
        email,
        fullName: parsed.data.fullName,
        requiresOtp: true,
        purpose: 'verify',
      });
    } catch (err) {
      next(err);
    }
  });

  // Verify email + password (then app prompts to send OTP)
  router.post('/login', async (req, res, next) => {
    try {
      const parsed = loginSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Valid email and password are required.' });
        return;
      }
      const email = parsed.data.email.toLowerCase();
      const row = await db.get<LearnerRow>('SELECT * FROM learners WHERE email = ?', [email]);
      if (!row || !row.password_hash || !row.password_salt) {
        res.status(401).json({ error: 'Invalid email or password.' });
        return;
      }
      if (!verifyPassword(parsed.data.password, row.password_hash, row.password_salt)) {
        res.status(401).json({ error: 'Invalid email or password.' });
        return;
      }

      res.json({
        ok: true,
        email: row.email,
        fullName: row.full_name,
        requiresOtp: true,
        purpose: 'verify',
      });
    } catch (err) {
      next(err);
    }
  });

  // Google/Gmail sign-in entry point (verifies Google ID token if provided & configured; otherwise falls back to email OTP)
  router.post('/google-start', async (req, res, next) => {
    try {
      const parsed = googleStartSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Valid Gmail address is required.' });
        return;
      }
      const email = parsed.data.email.toLowerCase();
      let verifiedByGoogle = false;
      let resolvedName = parsed.data.fullName || email.split('@')[0];

      const clientId = process.env.GOOGLE_CLIENT_ID?.trim();
      if (parsed.data.idToken && clientId) {
        const verifyRes = await fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(parsed.data.idToken)}`);
        if (verifyRes.ok) {
          const info = (await verifyRes.json()) as { email?: string; aud?: string; name?: string; email_verified?: string };
          if (info.aud === clientId && info.email?.toLowerCase() === email && info.email_verified === 'true') {
            verifiedByGoogle = true;
            if (info.name) resolvedName = info.name;
          }
        }
      }

      const now = new Date().toISOString();
      let row = await db.get<LearnerRow>('SELECT * FROM learners WHERE email = ?', [email]);
      if (!row) {
        const id = newId('lrn');
        await db.run(
          `INSERT INTO learners (id, email, full_name, password_hash, password_salt, auth_provider, email_verified, plan, created_at, updated_at)
           VALUES (?, ?, ?, NULL, NULL, 'google', ?, 'free_trial', ?, ?)`,
          [id, email, resolvedName, verifiedByGoogle ? 1 : 0, now, now]
        );
        row = await db.get<LearnerRow>('SELECT * FROM learners WHERE id = ?', [id]);
      }

      if (verifiedByGoogle && row) {
        res.json({ ok: true, requiresOtp: false, token: signLearnerToken(row), learner: toPublicLearner(row) });
        return;
      }

      res.json({ ok: true, email, fullName: row?.full_name || resolvedName, requiresOtp: true, purpose: 'google' });
    } catch (err) {
      next(err);
    }
  });

  // Send OTP email (for verify, google, or reset)
  router.post('/otp/send', async (req, res, next) => {
    try {
      const parsed = otpSendSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Valid email and OTP purpose required.' });
        return;
      }
      const email = parsed.data.email.toLowerCase();
      const row = await db.get<LearnerRow>('SELECT id FROM learners WHERE email = ?', [email]);
      if (!row && parsed.data.purpose !== 'reset') {
        res.status(404).json({ error: 'No account found for this email.' });
        return;
      }
      if (!row && parsed.data.purpose === 'reset') {
        // Avoid leaking whether an email exists
        res.json({ ok: true, sent: true });
        return;
      }

      const delivery = await issueOtp(db, email, parsed.data.purpose);
      res.json({
        ok: true,
        sent: delivery.sent,
        provider: delivery.provider,
        ...(delivery.devPreviewCode ? { devPreviewCode: delivery.devPreviewCode } : {}),
      });
    } catch (err) {
      next(err);
    }
  });

  // Verify OTP & issue learner JWT
  router.post('/otp/verify', async (req, res, next) => {
    try {
      const parsed = otpVerifySchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Enter a valid email and 6-digit OTP.' });
        return;
      }
      const email = parsed.data.email.toLowerCase();
      const result = await consumeOtp(db, email, parsed.data.purpose, parsed.data.code);
      if (!result.ok) {
        res.status(400).json({ error: result.error });
        return;
      }

      const now = new Date().toISOString();
      await db.run('UPDATE learners SET email_verified = 1, updated_at = ? WHERE email = ?', [now, email]);
      const row = await db.get<LearnerRow>('SELECT * FROM learners WHERE email = ?', [email]);
      if (!row) {
        res.status(404).json({ error: 'Account not found.' });
        return;
      }

      res.json({ ok: true, token: signLearnerToken(row), learner: toPublicLearner(row) });
    } catch (err) {
      next(err);
    }
  });

  // Forgot password -> sends reset OTP
  router.post('/password/forgot', async (req, res, next) => {
    try {
      const parsed = forgotSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Please enter a valid email address.' });
        return;
      }
      const email = parsed.data.email.toLowerCase();
      const row = await db.get<LearnerRow>('SELECT id FROM learners WHERE email = ?', [email]);
      if (!row) {
        res.json({ ok: true, sent: true });
        return;
      }
      const delivery = await issueOtp(db, email, 'reset');
      res.json({
        ok: true,
        sent: delivery.sent,
        provider: delivery.provider,
        ...(delivery.devPreviewCode ? { devPreviewCode: delivery.devPreviewCode } : {}),
      });
    } catch (err) {
      next(err);
    }
  });

  // Reset password using verified OTP
  router.post('/password/reset', async (req, res, next) => {
    try {
      const parsed = resetSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Valid email, 6-digit OTP, and password (min 6 chars) required.' });
        return;
      }
      const email = parsed.data.email.toLowerCase();
      const check = await consumeOtp(db, email, 'reset', parsed.data.code);
      if (!check.ok) {
        res.status(400).json({ error: check.error });
        return;
      }
      const row = await db.get<LearnerRow>('SELECT * FROM learners WHERE email = ?', [email]);
      if (!row) {
        res.status(404).json({ error: 'Account not found.' });
        return;
      }
      const { hash, salt } = hashPassword(parsed.data.newPassword);
      const now = new Date().toISOString();
      await db.run(
        'UPDATE learners SET password_hash = ?, password_salt = ?, email_verified = 1, updated_at = ? WHERE id = ?',
        [hash, salt, now, row.id]
      );
      const updated = await db.get<LearnerRow>('SELECT * FROM learners WHERE id = ?', [row.id]);
      res.json({ ok: true, token: signLearnerToken(updated!), learner: toPublicLearner(updated!) });
    } catch (err) {
      next(err);
    }
  });

  // Current learner profile (auto-restores plan across devices)
  router.get('/me', requireLearnerAuth, async (req, res, next) => {
    try {
      const payload = (req as Request & { learner?: LearnerJwtPayload }).learner!;
      const row = await db.get<LearnerRow>('SELECT * FROM learners WHERE id = ?', [payload.sub]);
      if (!row) {
        res.status(404).json({ error: 'Account not found.' });
        return;
      }
      res.json({ learner: toPublicLearner(row) });
    } catch (err) {
      next(err);
    }
  });

  // Update learner plan choice (free_trial | upgrade_selected; premium stays admin/payment-gated)
  router.post('/plan', requireLearnerAuth, async (req, res, next) => {
    try {
      const parsed = planSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid plan choice.' });
        return;
      }
      const payload = (req as Request & { learner?: LearnerJwtPayload }).learner!;
      const now = new Date().toISOString();
      await db.run('UPDATE learners SET plan = ?, updated_at = ? WHERE id = ?', [parsed.data.plan, now, payload.sub]);
      const row = await db.get<LearnerRow>('SELECT * FROM learners WHERE id = ?', [payload.sub]);
      res.json({ ok: true, learner: toPublicLearner(row!) });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
