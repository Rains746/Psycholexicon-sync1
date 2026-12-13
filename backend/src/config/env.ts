import dotenv from 'dotenv';
import crypto from 'crypto';

dotenv.config();

const isProd = process.env.NODE_ENV === 'production';

function requireSecret(name: string, devFallback: string): string {
  const val = process.env[name]?.trim();
  if (val && val.length >= 16) return val;
  if (isProd) {
    throw new Error(`Missing required environment variable in production: ${name} (min 16 chars)`);
  }
  return devFallback;
}

export const env = {
  nodeEnv: process.env.NODE_ENV || 'development',
  port: Number(process.env.PORT || 4000),
  databaseUrl: process.env.DATABASE_URL || 'sqlite:./data/psycholexicon_sync.db',
  jwtSecret: requireSecret('JWT_SECRET', crypto.createHash('sha256').update('dev-ephemeral-session-key').digest('hex')),
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '8h',
  corsOrigins: (process.env.CORS_ORIGINS || 'http://localhost:5173,http://localhost:4000').split(',').map((s) => s.trim()),
  rateLimitWindowMs: Number(process.env.RATE_LIMIT_WINDOW_MS || 60_000),
  rateLimitMaxAdmin: Number(process.env.RATE_LIMIT_MAX_ADMIN || 300),
  rateLimitMaxPublic: Number(process.env.RATE_LIMIT_MAX_PUBLIC || 120),
  bootstrapAdminEmail: process.env.BOOTSTRAP_ADMIN_EMAIL || '',
  bootstrapAdminPassword: process.env.BOOTSTRAP_ADMIN_PASSWORD || '',
};
