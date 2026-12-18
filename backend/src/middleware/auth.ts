import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { env } from '../config/env';
import { DatabaseAdapter } from '../db/database';
import { newId } from '../utils/crypto';

export type UserRole = 'SUPER_ADMIN' | 'ADMIN' | 'EDITOR' | 'VIEWER';

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  role: UserRole;
}

export interface AuthedRequest extends Request {
  user?: AuthUser;
  db?: DatabaseAdapter;
}

export function signToken(user: AuthUser): string {
  return jwt.sign(
    { sub: user.id, email: user.email, name: user.name, role: user.role },
    env.jwtSecret,
    { expiresIn: env.jwtExpiresIn as jwt.SignOptions['expiresIn'] }
  );
}

export function requireAuth(req: AuthedRequest, res: Response, next: NextFunction): void {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!token) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }
  try {
    const decoded = jwt.verify(token, env.jwtSecret, { algorithms: ['HS256'] }) as { sub: string; email: string; name: string; role: UserRole };
    if (!decoded.sub || !['SUPER_ADMIN', 'ADMIN', 'EDITOR', 'VIEWER'].includes(decoded.role)) {
      res.status(403).json({ error: 'Administrator token required' });
      return;
    }
    req.user = { id: decoded.sub, email: decoded.email, name: decoded.name, role: decoded.role };
    next();
  } catch {
    res.status(401).json({ error: 'Invalid or expired session token' });
  }
}

export function requireRole(...roles: UserRole[]) {
  return (req: AuthedRequest, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    if (!roles.includes(req.user.role)) {
      res.status(403).json({ error: `Forbidden: requires one of [${roles.join(', ')}]` });
      return;
    }
    next();
  };
}

export async function recordAudit(
  db: DatabaseAdapter,
  user: AuthUser | undefined,
  action: string,
  entityType: string,
  entityId: string,
  details: Record<string, unknown> = {}
): Promise<void> {
  await db.run(
    `INSERT INTO audit_logs (id, actor_id, actor_email, action, entity_type, entity_id, details_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      newId('aud'),
      user?.id || 'system',
      user?.email || 'system@psycholexicon.sync',
      action,
      entityType,
      entityId,
      JSON.stringify(details),
      new Date().toISOString(),
    ]
  );
}

export function structuredLogger(req: Request, res: Response, next: NextFunction): void {
  const start = Date.now();
  res.on('finish', () => {
    if (env.nodeEnv === 'test') return;
    const entry = {
      ts: new Date().toISOString(),
      method: req.method,
      path: req.path,
      status: res.statusCode,
      durationMs: Date.now() - start,
    };
    console.log(JSON.stringify(entry));
  });
  next();
}

export function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction): void {
  const message = err instanceof Error ? err.message : 'Internal server error';
  const status = (err as { status?: number })?.status || 500;
  res.status(status).json({ error: status >= 500 ? 'Internal server error' : message });
}
