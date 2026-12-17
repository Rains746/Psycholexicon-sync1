import { Router, Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { DatabaseAdapter } from '../db/database';
import { env } from '../config/env';
import { newId } from '../utils/crypto';

interface LearnerJwtPayload {
  sub: string;
  email: string;
  fullName: string;
  role: 'LEARNER';
}

interface AuthedLearnerRequest extends Request {
  learner?: LearnerJwtPayload;
}

function getOptionalLearner(req: Request): LearnerJwtPayload | null {
  const auth = req.headers.authorization;
  if (!auth || !auth.startsWith('Bearer ')) return null;
  try {
    const payload = jwt.verify(auth.slice(7), env.jwtSecret) as LearnerJwtPayload;
    if (payload && payload.role === 'LEARNER' && payload.sub) return payload;
    return null;
  } catch {
    return null;
  }
}

function requireLearnerAuth(req: AuthedLearnerRequest, res: Response, next: NextFunction): void {
  const learner = getOptionalLearner(req);
  if (!learner) {
    res.status(401).json({ error: 'Please sign in to use this feature.' });
    return;
  }
  req.learner = learner;
  next();
}

function makeHandle(fullName: string, id: string): string {
  const base = (fullName || 'learner').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 14) || 'learner';
  return '@' + base + '_' + id.slice(-4).toLowerCase();
}

async function ensureCommunityTables(db: DatabaseAdapter): Promise<void> {
  const statements = [
    `CREATE TABLE IF NOT EXISTS community_posts (
      id TEXT PRIMARY KEY,
      author_id TEXT NOT NULL,
      author_name TEXT NOT NULL,
      post_type TEXT NOT NULL DEFAULT 'text',
      category_tag TEXT NOT NULL DEFAULT 'General',
      content TEXT NOT NULL,
      video_url TEXT,
      video_title TEXT,
      poll_options_json TEXT,
      poll_correct_idx INTEGER,
      poll_explanation TEXT,
      is_official INTEGER NOT NULL DEFAULT 0,
      is_pinned INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS community_post_likes (
      post_id TEXT NOT NULL,
      learner_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (post_id, learner_id)
    )`,
    `CREATE TABLE IF NOT EXISTS community_post_comments (
      id TEXT PRIMARY KEY,
      post_id TEXT NOT NULL,
      author_id TEXT NOT NULL,
      author_name TEXT NOT NULL,
      body TEXT NOT NULL,
      created_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS community_poll_votes (
      post_id TEXT NOT NULL,
      learner_id TEXT NOT NULL,
      option_idx INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (post_id, learner_id)
    )`,
    `CREATE TABLE IF NOT EXISTS community_post_reports (
      id TEXT PRIMARY KEY,
      post_id TEXT NOT NULL,
      reporter_id TEXT NOT NULL,
      reason TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'OPEN',
      created_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS learner_follows (
      follower_id TEXT NOT NULL,
      following_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (follower_id, following_id)
    )`,
    `CREATE TABLE IF NOT EXISTS learner_blocks (
      blocker_id TEXT NOT NULL,
      blocked_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (blocker_id, blocked_id)
    )`,
    `CREATE TABLE IF NOT EXISTS dm_threads (
      id TEXT PRIMARY KEY,
      user_a TEXT NOT NULL,
      user_b TEXT NOT NULL,
      folder_for_a TEXT NOT NULL DEFAULT 'primary',
      folder_for_b TEXT NOT NULL DEFAULT 'requests',
      unread_a INTEGER NOT NULL DEFAULT 0,
      unread_b INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS dm_messages (
      id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      sender_id TEXT NOT NULL,
      body TEXT NOT NULL,
      created_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS learner_notifications (
      id TEXT PRIMARY KEY,
      recipient_id TEXT,
      type TEXT NOT NULL,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      actor_name TEXT,
      ref_id TEXT,
      is_read INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS learner_profiles (
      learner_id TEXT PRIMARY KEY,
      display_name TEXT,
      handle TEXT,
      bio TEXT,
      study_focus TEXT,
      avatar_color TEXT,
      avatar_url TEXT,
      updated_at TEXT NOT NULL
    )`,

    `CREATE TABLE IF NOT EXISTS support_tickets (
      id TEXT PRIMARY KEY,
      learner_id TEXT NOT NULL,
      learner_email TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'ticket',
      topic TEXT NOT NULL,
      lesson_ref TEXT,
      app_version TEXT,
      message TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'OPEN',
      created_at TEXT NOT NULL
    )`
  ];
  for (const sql of statements) {
    await db.exec(sql);
  }
}

const createPostSchema = z.object({
  postType: z.enum(['text', 'video', 'poll']).default('text'),
  categoryTag: z.string().trim().min(1).max(40).default('#General'),
  content: z.string().trim().min(1).max(2000),
  videoUrl: z.string().trim().url().max(500).optional().or(z.literal('')),
  videoTitle: z.string().trim().max(140).optional(),
  pollOptions: z.array(z.string().trim().min(1).max(160)).min(2).max(4).optional(),
  pollCorrectIdx: z.number().int().min(0).max(3).optional(),
  pollExplanation: z.string().trim().max(400).optional(),
});

const commentSchema = z.object({
  body: z.string().trim().min(1).max(800),
});

const voteSchema = z.object({
  optionIdx: z.number().int().min(0).max(3),
});

const reportSchema = z.object({
  reason: z.string().trim().min(2).max(300).default('Inappropriate or off-topic content'),
});

const startDmSchema = z.object({
  targetLearnerId: z.string().trim().min(1),
});

const dmMessageSchema = z.object({
  body: z.string().trim().min(1).max(1500),
});

const dmActionSchema = z.object({
  action: z.enum(['accept', 'delete', 'block']),
});

const SAFE_AVATAR_COLOR_RE = /^(?:#[0-9a-fA-F]{3,8}|linear-gradient\([0-9a-zA-Z#,%.\s()-]{4,100}\))$/;
const SAFE_HTTPS_URL_RE = /^https:\/\/[^\s"'<>]+$/i;
const SAFE_DATA_IMG_RE = /^data:image\/(?:jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/i;

const profileSchema = z.object({
  displayName: z.string().trim().min(2).max(60),
  handle: z.string().trim().min(2).max(32).regex(/^[a-zA-Z0-9_]+$/, 'Handle can only use letters, numbers, and underscores'),
  bio: z.string().trim().max(240).optional(),
  studyFocus: z.string().trim().max(80).optional(),
  avatarColor: z.string().trim().max(120).refine(
    (v) => !v || (SAFE_AVATAR_COLOR_RE.test(v) && !/url\s*\(|expression\s*\(|;/i.test(v)),
    'Invalid avatar color format'
  ).optional(),
  avatarUrl: z.string().trim().max(120000).refine(
    (v) => !v || (v.length <= 500 && SAFE_HTTPS_URL_RE.test(v)) || SAFE_DATA_IMG_RE.test(v),
    'Avatar must be a valid https:// URL or compressed JPEG/PNG/WebP image'
  ).optional(),
});

const supportSchema = z.object({
  kind: z.enum(['lesson_report', 'ticket']).default('ticket'),
  topic: z.string().trim().min(2).max(120),
  lessonRef: z.string().trim().max(200).optional(),
  appVersion: z.string().trim().max(60).optional(),
  message: z.string().trim().min(2).max(2000),
});

export function createCommunityRouter(db: DatabaseAdapter): Router {
  const router = Router();
  const ready = ensureCommunityTables(db);

  router.use(async (_req, _res, next) => {
    try {
      await ready;
      next();
    } catch (err) {
      next(err);
    }
  });

  // 1. LIST POSTS (real DB records only)
  router.get('/posts', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const me = getOptionalLearner(req);
      const tag = String(req.query.tag || '').trim();
      const postType = String(req.query.type || '').trim();
      const filter = String(req.query.filter || '').trim().toLowerCase();

      let sql = `SELECT * FROM community_posts WHERE 1=1`;
      const params: unknown[] = [];
      if (tag && tag !== 'All' && tag !== 'Official' && tag !== 'Videos') {
        sql += ` AND category_tag = ?`;
        params.push(tag);
      }
      if (tag === 'Official') {
        sql += ` AND is_official = 1`;
      }
      if (tag === 'Videos' || postType === 'video' || filter === 'video') {
        sql += ` AND post_type = 'video'`;
      }
      if (postType === 'poll' || filter === 'poll') {
        sql += ` AND post_type = 'poll'`;
      }
      sql += ` ORDER BY is_pinned DESC, created_at DESC LIMIT 60`;

      const rows = await db.all<any>(sql, params);
      const myFollows = new Set<string>();
      const myBlocks = new Set<string>();
      if (me) {
        const fRows = await db.all<{ following_id: string }>(`SELECT following_id FROM learner_follows WHERE follower_id = ?`, [me.sub]);
        fRows.forEach(r => myFollows.add(r.following_id));
        const bRows = await db.all<{ blocked_id: string }>(`SELECT blocked_id FROM learner_blocks WHERE blocker_id = ?`, [me.sub]);
        bRows.forEach(r => myBlocks.add(r.blocked_id));
      }

      const visibleRows = rows.filter((r) => !myBlocks.has(r.author_id) && (filter !== 'following' || myFollows.has(r.author_id)));
      const postIds = visibleRows.map((r) => String(r.id));
      const authorIds = Array.from(new Set(visibleRows.map((r) => String(r.author_id))));

      const likesMap = new Map<string, number>();
      const commentsMap = new Map<string, number>();
      const myLikedSet = new Set<string>();
      const pollVotesMap = new Map<string, Map<number, number>>();
      const myPollVoteMap = new Map<string, number>();
      const profileMap = new Map<string, { display_name?: string; handle?: string; avatar_color?: string; avatar_url?: string }>();

      if (postIds.length > 0) {
        const ph = postIds.map(() => '?').join(',');
        const likeCounts = await db.all<{ post_id: string; cnt: number }>(
          `SELECT post_id, COUNT(*) AS cnt FROM community_post_likes WHERE post_id IN (${ph}) GROUP BY post_id`,
          postIds
        );
        likeCounts.forEach((x) => likesMap.set(String(x.post_id), Number(x.cnt || 0)));

        const commCounts = await db.all<{ post_id: string; cnt: number }>(
          `SELECT post_id, COUNT(*) AS cnt FROM community_post_comments WHERE post_id IN (${ph}) GROUP BY post_id`,
          postIds
        );
        commCounts.forEach((x) => commentsMap.set(String(x.post_id), Number(x.cnt || 0)));

        if (me) {
          const myLikes = await db.all<{ post_id: string }>(
            `SELECT post_id FROM community_post_likes WHERE learner_id = ? AND post_id IN (${ph})`,
            [me.sub, ...postIds]
          );
          myLikes.forEach((x) => myLikedSet.add(String(x.post_id)));
        }

        const pollPostIds = visibleRows.filter((r) => r.post_type === 'poll').map((r) => String(r.id));
        if (pollPostIds.length > 0) {
          const pph = pollPostIds.map(() => '?').join(',');
          const allVotes = await db.all<{ post_id: string; option_idx: number; cnt: number }>(
            `SELECT post_id, option_idx, COUNT(*) AS cnt FROM community_poll_votes WHERE post_id IN (${pph}) GROUP BY post_id, option_idx`,
            pollPostIds
          );
          allVotes.forEach((v) => {
            const pid = String(v.post_id);
            if (!pollVotesMap.has(pid)) pollVotesMap.set(pid, new Map());
            pollVotesMap.get(pid)!.set(Number(v.option_idx), Number(v.cnt || 0));
          });
          if (me) {
            const myVotes = await db.all<{ post_id: string; option_idx: number }>(
              `SELECT post_id, option_idx FROM community_poll_votes WHERE learner_id = ? AND post_id IN (${pph})`,
              [me.sub, ...pollPostIds]
            );
            myVotes.forEach((v) => myPollVoteMap.set(String(v.post_id), Number(v.option_idx)));
          }
        }
      }

      if (authorIds.length > 0) {
        const aph = authorIds.map(() => '?').join(',');
        const profRows = await db.all<any>(
          `SELECT learner_id, display_name, handle, avatar_color, avatar_url FROM learner_profiles WHERE learner_id IN (${aph})`,
          authorIds
        );
        profRows.forEach((p) => profileMap.set(String(p.learner_id), p));
      }

      const posts = visibleRows.map((r) => {
        const pid = String(r.id);
        const prof = profileMap.get(String(r.author_id));
        let poll = null;
        if (r.post_type === 'poll' && r.poll_options_json) {
          let options: string[] = [];
          try { options = JSON.parse(r.poll_options_json); } catch { options = []; }
          const vmap = pollVotesMap.get(pid);
          const votes = options.map((_, i) => (vmap ? (vmap.get(i) || 0) : 0));
          poll = {
            options,
            votes,
            correctIdx: r.poll_correct_idx !== null && r.poll_correct_idx !== undefined ? Number(r.poll_correct_idx) : null,
            explanation: r.poll_explanation || '',
            votedIdx: myPollVoteMap.has(pid) ? myPollVoteMap.get(pid)! : null,
          };
        }

        const resolvedName = (prof && prof.display_name) || r.author_name;
        const resolvedHandle = (prof && prof.handle) ? `@${prof.handle.replace(/^@/, '')}` : makeHandle(resolvedName, r.author_id);

        return {
          id: r.id,
          authorId: r.author_id,
          authorName: resolvedName,
          authorHandle: resolvedHandle,
          authorAvatarColor: (prof && prof.avatar_color) || '',
          authorAvatarUrl: (prof && prof.avatar_url) || '',
          postType: r.post_type,
          categoryTag: r.category_tag,
          content: r.content,
          videoUrl: r.video_url || '',
          videoTitle: r.video_title || '',
          poll,
          isOfficial: Boolean(r.is_official),
          isPinned: Boolean(r.is_pinned),
          likes: likesMap.get(pid) || 0,
          commentsCount: commentsMap.get(pid) || 0,
          likedByMe: myLikedSet.has(pid),
          isFollowingAuthor: myFollows.has(r.author_id),
          createdAt: r.created_at,
        };
      });

      res.json({ posts });
    } catch (err) {
      next(err);
    }
  });

  // 2. CREATE POST (Text, Video URL, or MCQ Poll)
  router.post('/posts', requireLearnerAuth, async (req: AuthedLearnerRequest, res: Response, next: NextFunction) => {
    try {
      const parsed = createPostSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid post payload' });
        return;
      }
      const d = parsed.data;
      if (d.postType === 'video' && !d.videoUrl) {
        res.status(400).json({ error: 'Please provide a valid video URL (MP4, WebM, or YouTube link).' });
        return;
      }
      if (d.postType === 'poll' && (!d.pollOptions || d.pollOptions.length < 2)) {
        res.status(400).json({ error: 'Please provide at least 2 poll options.' });
        return;
      }

      const id = newId('post');
      const now = new Date().toISOString();
      const isOfficial = req.learner!.email.toLowerCase() === 'rainsegnelr@gmail.com' ? 1 : 0;

      await db.run(
        `INSERT INTO community_posts (id, author_id, author_name, post_type, category_tag, content, video_url, video_title, poll_options_json, poll_correct_idx, poll_explanation, is_official, is_pinned, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
        [
          id,
          req.learner!.sub,
          req.learner!.fullName,
          d.postType,
          d.categoryTag,
          d.content,
          d.videoUrl || null,
          d.videoTitle || null,
          d.pollOptions ? JSON.stringify(d.pollOptions) : null,
          d.pollCorrectIdx !== undefined ? d.pollCorrectIdx : null,
          d.pollExplanation || null,
          isOfficial,
          now,
        ]
      );

      res.status(201).json({ id, createdAt: now });
    } catch (err) {
      next(err);
    }
  });

  // 3. LIKE / UNLIKE POST
  router.post('/posts/:id/like', requireLearnerAuth, async (req: AuthedLearnerRequest, res: Response, next: NextFunction) => {
    try {
      const postId = String(req.params.id);
      const post = await db.get<any>(`SELECT id, author_id, content FROM community_posts WHERE id = ?`, [postId]);
      if (!post) { res.status(404).json({ error: 'Post not found' }); return; }

      const existing = await db.get(`SELECT 1 FROM community_post_likes WHERE post_id = ? AND learner_id = ?`, [postId, req.learner!.sub]);
      let liked = false;
      if (existing) {
        await db.run(`DELETE FROM community_post_likes WHERE post_id = ? AND learner_id = ?`, [postId, req.learner!.sub]);
      } else {
        liked = true;
        const now = new Date().toISOString();
        await db.run(`INSERT INTO community_post_likes (post_id, learner_id, created_at) VALUES (?, ?, ?)`, [postId, req.learner!.sub, now]);
        if (post.author_id !== req.learner!.sub) {
          await db.run(
            `INSERT INTO learner_notifications (id, recipient_id, type, title, body, actor_name, ref_id, is_read, created_at) VALUES (?, ?, 'like', ?, ?, ?, ?, 0, ?)`,
            [newId('notif'), post.author_id, `${req.learner!.fullName} liked your post`, String(post.content || '').slice(0, 90), req.learner!.fullName, postId, now]
          );
        }
      }
      const cntRow = await db.get<{ cnt: number }>(`SELECT COUNT(*) AS cnt FROM community_post_likes WHERE post_id = ?`, [postId]);
      res.json({ liked, likes: Number(cntRow?.cnt || 0) });
    } catch (err) {
      next(err);
    }
  });

  // 4. COMMENTS
  router.get('/posts/:id/comments', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const rows = await db.all<any>(
        `SELECT id, author_id, author_name, body, created_at FROM community_post_comments WHERE post_id = ? ORDER BY created_at ASC LIMIT 100`,
        [req.params.id]
      );
      res.json({
        comments: rows.map(r => ({
          id: r.id,
          authorId: r.author_id,
          authorName: r.author_name,
          authorHandle: makeHandle(r.author_name, r.author_id),
          body: r.body,
          createdAt: r.created_at,
        })),
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/posts/:id/comments', requireLearnerAuth, async (req: AuthedLearnerRequest, res: Response, next: NextFunction) => {
    try {
      const parsed = commentSchema.safeParse(req.body);
      if (!parsed.success) { res.status(400).json({ error: 'Comment cannot be empty.' }); return; }
      const postId = String(req.params.id);
      const post = await db.get<any>(`SELECT id, author_id FROM community_posts WHERE id = ?`, [postId]);
      if (!post) { res.status(404).json({ error: 'Post not found' }); return; }

      const id = newId('cmt');
      const now = new Date().toISOString();
      await db.run(
        `INSERT INTO community_post_comments (id, post_id, author_id, author_name, body, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
        [id, postId, req.learner!.sub, req.learner!.fullName, parsed.data.body, now]
      );
      if (post.author_id !== req.learner!.sub) {
        await db.run(
          `INSERT INTO learner_notifications (id, recipient_id, type, title, body, actor_name, ref_id, is_read, created_at) VALUES (?, ?, 'comment', ?, ?, ?, ?, 0, ?)`,
          [newId('notif'), post.author_id, `${req.learner!.fullName} commented on your post`, parsed.data.body.slice(0, 100), req.learner!.fullName, postId, now]
        );
      }
      res.status(201).json({
        comment: {
          id,
          authorId: req.learner!.sub,
          authorName: req.learner!.fullName,
          authorHandle: makeHandle(req.learner!.fullName, req.learner!.sub),
          body: parsed.data.body,
          createdAt: now,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  // 5. VOTE ON POLL
  router.post('/posts/:id/vote', requireLearnerAuth, async (req: AuthedLearnerRequest, res: Response, next: NextFunction) => {
    try {
      const parsed = voteSchema.safeParse(req.body);
      if (!parsed.success) { res.status(400).json({ error: 'Invalid option' }); return; }
      const postId = String(req.params.id);
      const existing = await db.get(`SELECT 1 FROM community_poll_votes WHERE post_id = ? AND learner_id = ?`, [postId, req.learner!.sub]);
      if (!existing) {
        await db.run(
          `INSERT INTO community_poll_votes (post_id, learner_id, option_idx, created_at) VALUES (?, ?, ?, ?)`,
          [postId, req.learner!.sub, parsed.data.optionIdx, new Date().toISOString()]
        );
      }
      res.json({ ok: true, optionIdx: parsed.data.optionIdx });
    } catch (err) {
      next(err);
    }
  });

  // 6. REPORT POST
  router.post('/posts/:id/report', requireLearnerAuth, async (req: AuthedLearnerRequest, res: Response, next: NextFunction) => {
    try {
      const parsed = reportSchema.safeParse(req.body || {});
      const reason = parsed.success ? parsed.data.reason : 'Reported by learner';
      await db.run(
        `INSERT INTO community_post_reports (id, post_id, reporter_id, reason, status, created_at) VALUES (?, ?, ?, ?, 'OPEN', ?)`,
        [newId('rep'), String(req.params.id), req.learner!.sub, reason, new Date().toISOString()]
      );
      res.status(201).json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  // 7. FOLLOW / UNFOLLOW LEARNER & PUBLIC PROFILE
  router.post('/follow/:learnerId', requireLearnerAuth, async (req: AuthedLearnerRequest, res: Response, next: NextFunction) => {
    try {
      const targetId = String(req.params.learnerId);
      const meId = req.learner!.sub;
      if (targetId === meId) { res.status(400).json({ error: 'Cannot follow yourself' }); return; }

      const existing = await db.get(`SELECT 1 FROM learner_follows WHERE follower_id = ? AND following_id = ?`, [meId, targetId]);
      let following = false;
      if (existing) {
        await db.run(`DELETE FROM learner_follows WHERE follower_id = ? AND following_id = ?`, [meId, targetId]);
      } else {
        following = true;
        const now = new Date().toISOString();
        await db.run(`INSERT INTO learner_follows (follower_id, following_id, created_at) VALUES (?, ?, ?)`, [meId, targetId, now]);
        await db.run(
          `INSERT INTO learner_notifications (id, recipient_id, type, title, body, actor_name, ref_id, is_read, created_at) VALUES (?, ?, 'follow', ?, ?, ?, ?, 0, ?)`,
          [newId('notif'), targetId, `${req.learner!.fullName} started following you`, 'You can now message each other in Primary Inbox.', req.learner!.fullName, meId, now]
        );
        // If a pending DM request exists from targetId to meId, auto-promote it to primary!
        await db.run(`UPDATE dm_threads SET folder_for_a = 'primary' WHERE user_a = ? AND user_b = ?`, [meId, targetId]);
        await db.run(`UPDATE dm_threads SET folder_for_b = 'primary' WHERE user_b = ? AND user_a = ?`, [meId, targetId]);
      }
      res.json({ following });
    } catch (err) {
      next(err);
    }
  });

  router.get('/profile/me', requireLearnerAuth, async (req: AuthedLearnerRequest, res: Response, next: NextFunction) => {
    try {
      const meId = req.learner!.sub;
      const p = await db.get<any>(`SELECT * FROM learner_profiles WHERE learner_id = ?`, [meId]);
      const acct = await db.get<any>(`SELECT id, full_name FROM learner_accounts WHERE id = ?`, [meId]);
      if (!p) {
        res.json({ profile: null, defaultName: acct?.full_name || req.learner!.fullName });
        return;
      }
      res.json({
        profile: {
          id: meId,
          displayName: p.display_name || acct?.full_name || req.learner!.fullName,
          handle: p.handle || '',
          bio: p.bio || '',
          studyFocus: p.study_focus || 'General Psychology',
          avatarColor: p.avatar_color || 'linear-gradient(135deg,#6736C9,#4C249E)',
          avatarUrl: p.avatar_url || '',
          updatedAt: p.updated_at,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/profile/me', requireLearnerAuth, async (req: AuthedLearnerRequest, res: Response, next: NextFunction) => {
    try {
      const parsed = profileSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid profile data' });
        return;
      }
      const meId = req.learner!.sub;
      const handle = parsed.data.handle.toLowerCase();
      const conflict = await db.get<any>(
        `SELECT learner_id FROM learner_profiles WHERE LOWER(handle) = ? AND learner_id != ?`,
        [handle, meId]
      );
      if (conflict) {
        res.status(409).json({ error: 'That @username is already taken. Try another one.' });
        return;
      }
      const now = new Date().toISOString();
      const existing = await db.get<any>(`SELECT learner_id FROM learner_profiles WHERE learner_id = ?`, [meId]);
      if (existing) {
        await db.run(
          `UPDATE learner_profiles SET display_name = ?, handle = ?, bio = ?, study_focus = ?, avatar_color = ?, avatar_url = ?, updated_at = ? WHERE learner_id = ?`,
          [parsed.data.displayName, handle, parsed.data.bio || '', parsed.data.studyFocus || 'General Psychology', parsed.data.avatarColor || 'linear-gradient(135deg,#6736C9,#4C249E)', parsed.data.avatarUrl || '', now, meId]
        );
      } else {
        await db.run(
          `INSERT INTO learner_profiles (learner_id, display_name, handle, bio, study_focus, avatar_color, avatar_url, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [meId, parsed.data.displayName, handle, parsed.data.bio || '', parsed.data.studyFocus || 'General Psychology', parsed.data.avatarColor || 'linear-gradient(135deg,#6736C9,#4C249E)', parsed.data.avatarUrl || '', now]
        );
      }
      await db.run(`UPDATE learner_accounts SET full_name = ? WHERE id = ?`, [parsed.data.displayName, meId]);
      res.json({
        ok: true,
        profile: {
          id: meId,
          displayName: parsed.data.displayName,
          handle,
          bio: parsed.data.bio || '',
          studyFocus: parsed.data.studyFocus || 'General Psychology',
          avatarColor: parsed.data.avatarColor || 'linear-gradient(135deg,#6736C9,#4C249E)',
          avatarUrl: parsed.data.avatarUrl || '',
          updatedAt: now,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/profile/:learnerId', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const targetId = String(req.params.learnerId);
      const me = getOptionalLearner(req);
      const row = await db.get<{ id: string; full_name: string; plan: string; created_at: string }>(
        `SELECT id, full_name, plan, created_at FROM learner_accounts WHERE id = ?`,
        [targetId]
      );
      if (!row) { res.status(404).json({ error: 'Learner not found' }); return; }

      const followers = await db.get<{ cnt: number }>(`SELECT COUNT(*) AS cnt FROM learner_follows WHERE following_id = ?`, [targetId]);
      const following = await db.get<{ cnt: number }>(`SELECT COUNT(*) AS cnt FROM learner_follows WHERE follower_id = ?`, [targetId]);
      const postCount = await db.get<{ cnt: number }>(`SELECT COUNT(*) AS cnt FROM community_posts WHERE author_id = ?`, [targetId]);
      const iFollow = me ? Boolean(await db.get(`SELECT 1 FROM learner_follows WHERE follower_id = ? AND following_id = ?`, [me.sub, targetId])) : false;
      const followsMe = me ? Boolean(await db.get(`SELECT 1 FROM learner_follows WHERE follower_id = ? AND following_id = ?`, [targetId, me.sub])) : false;

      const ext = await db.get<any>(`SELECT display_name, handle, bio, study_focus, avatar_color, avatar_url FROM learner_profiles WHERE learner_id = ?`, [targetId]);
      res.json({
        profile: {
          id: row.id,
          name: ext?.display_name || row.full_name,
          fullName: ext?.display_name || row.full_name,
          handle: ext?.handle ? ('@' + ext.handle) : makeHandle(row.full_name, row.id),
          bio: ext?.bio || '',
          studyFocus: ext?.study_focus || '',
          avatarColor: ext?.avatar_color || '',
          avatarUrl: ext?.avatar_url || '',
          followersCount: Number(followers?.cnt || 0),
          followingCount: Number(following?.cnt || 0),
          postsCount: Number(postCount?.cnt || 0),
          iFollow,
          followsMe,
          joinedAt: row.created_at,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  // 8. REAL INSTAGRAM/MESSENGER-STYLE INBOX (PRIMARY vs REQUESTS BY FOLLOW STATUS)
  router.get('/inbox', requireLearnerAuth, async (req: AuthedLearnerRequest, res: Response, next: NextFunction) => {
    try {
      const meId = req.learner!.sub;
      const rows = await db.all<any>(
        `SELECT * FROM dm_threads WHERE user_a = ? OR user_b = ? ORDER BY updated_at DESC LIMIT 80`,
        [meId, meId]
      );
      const out = [];
      for (const t of rows) {
        const isA = t.user_a === meId;
        const otherId = isA ? t.user_b : t.user_a;
        const blocked = await db.get(`SELECT 1 FROM learner_blocks WHERE blocker_id = ? AND blocked_id = ?`, [meId, otherId]);
        if (blocked) continue;
        const other = await db.get<{ id: string; full_name: string }>(`SELECT id, full_name FROM learner_accounts WHERE id = ?`, [otherId]);
        if (!other) continue;
        const lastMsg = await db.get<any>(`SELECT sender_id, body, created_at FROM dm_messages WHERE thread_id = ? ORDER BY created_at DESC LIMIT 1`, [t.id]);
        const iFollow = Boolean(await db.get(`SELECT 1 FROM learner_follows WHERE follower_id = ? AND following_id = ?`, [meId, otherId]));
        const followsMe = Boolean(await db.get(`SELECT 1 FROM learner_follows WHERE follower_id = ? AND following_id = ?`, [otherId, meId]));
        const folder = isA ? t.folder_for_a : t.folder_for_b;
        const unread = Boolean(isA ? t.unread_a : t.unread_b);
        out.push({
          id: t.id,
          otherId: other.id,
          otherName: other.full_name,
          otherHandle: makeHandle(other.full_name, other.id),
          folder,
          unread,
          iFollow,
          followsMe,
          lastMessage: lastMsg ? { fromMe: lastMsg.sender_id === meId, body: lastMsg.body, createdAt: lastMsg.created_at } : null,
          updatedAt: t.updated_at,
        });
      }
      res.json({ threads: out });
    } catch (err) {
      next(err);
    }
  });

  router.post('/inbox/start', requireLearnerAuth, async (req: AuthedLearnerRequest, res: Response, next: NextFunction) => {
    try {
      const parsed = startDmSchema.safeParse(req.body);
      if (!parsed.success) { res.status(400).json({ error: 'Target learner required' }); return; }
      const meId = req.learner!.sub;
      const otherId = parsed.data.targetLearnerId;
      if (meId === otherId) { res.status(400).json({ error: 'Cannot message yourself' }); return; }

      const existing = await db.get<any>(
        `SELECT * FROM dm_threads WHERE (user_a = ? AND user_b = ?) OR (user_a = ? AND user_b = ?)`,
        [meId, otherId, otherId, meId]
      );
      if (existing) {
        res.json({ threadId: existing.id, folder: existing.user_a === meId ? existing.folder_for_a : existing.folder_for_b });
        return;
      }

      // Does target follow me? If yes -> goes to their Primary; if not -> goes to their Requests!
      const targetFollowsMe = Boolean(await db.get(`SELECT 1 FROM learner_follows WHERE follower_id = ? AND following_id = ?`, [otherId, meId]));
      const id = newId('dm');
      const now = new Date().toISOString();
      await db.run(
        `INSERT INTO dm_threads (id, user_a, user_b, folder_for_a, folder_for_b, unread_a, unread_b, updated_at) VALUES (?, ?, ?, 'primary', ?, 0, 0, ?)`,
        [id, meId, otherId, targetFollowsMe ? 'primary' : 'requests', now]
      );
      res.status(201).json({ threadId: id, folder: 'primary', recipientFolder: targetFollowsMe ? 'primary' : 'requests' });
    } catch (err) {
      next(err);
    }
  });

  router.get('/inbox/:threadId', requireLearnerAuth, async (req: AuthedLearnerRequest, res: Response, next: NextFunction) => {
    try {
      const meId = req.learner!.sub;
      const th = await db.get<any>(`SELECT * FROM dm_threads WHERE id = ? AND (user_a = ? OR user_b = ?)`, [req.params.threadId, meId, meId]);
      if (!th) { res.status(404).json({ error: 'Conversation not found' }); return; }
      const isA = th.user_a === meId;
      const folder = isA ? th.folder_for_a : th.folder_for_b;
      // Only clear unread when in primary (keep unseen in requests until accepted!)
      if (folder === 'primary') {
        await db.run(isA ? `UPDATE dm_threads SET unread_a = 0 WHERE id = ?` : `UPDATE dm_threads SET unread_b = 0 WHERE id = ?`, [th.id]);
      }
      const msgs = await db.all<any>(`SELECT id, sender_id, body, created_at FROM dm_messages WHERE thread_id = ? ORDER BY created_at ASC LIMIT 120`, [th.id]);
      res.json({
        folder,
        messages: msgs.map(m => ({ id: m.id, fromMe: m.sender_id === meId, body: m.body, createdAt: m.created_at })),
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/inbox/:threadId/messages', requireLearnerAuth, async (req: AuthedLearnerRequest, res: Response, next: NextFunction) => {
    try {
      const parsed = dmMessageSchema.safeParse(req.body);
      if (!parsed.success) { res.status(400).json({ error: 'Message cannot be empty' }); return; }
      const meId = req.learner!.sub;
      const th = await db.get<any>(`SELECT * FROM dm_threads WHERE id = ? AND (user_a = ? OR user_b = ?)`, [req.params.threadId, meId, meId]);
      if (!th) { res.status(404).json({ error: 'Conversation not found' }); return; }

      const isA = th.user_a === meId;
      const otherId = isA ? th.user_b : th.user_a;
      const blockedByOther = await db.get(`SELECT 1 FROM learner_blocks WHERE blocker_id = ? AND blocked_id = ?`, [otherId, meId]);
      if (blockedByOther) { res.status(403).json({ error: 'You cannot message this learner.' }); return; }

      const id = newId('msg');
      const now = new Date().toISOString();
      await db.run(`INSERT INTO dm_messages (id, thread_id, sender_id, body, created_at) VALUES (?, ?, ?, ?, ?)`, [id, th.id, meId, parsed.data.body, now]);
      await db.run(
        isA
          ? `UPDATE dm_threads SET unread_b = 1, updated_at = ? WHERE id = ?`
          : `UPDATE dm_threads SET unread_a = 1, updated_at = ? WHERE id = ?`,
        [now, th.id]
      );
      const otherFolder = isA ? th.folder_for_b : th.folder_for_a;
      await db.run(
        `INSERT INTO learner_notifications (id, recipient_id, type, title, body, actor_name, ref_id, is_read, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)`,
        [
          newId('notif'),
          otherId,
          otherFolder === 'requests' ? 'dm_request' : 'dm',
          otherFolder === 'requests' ? `Message request from ${req.learner!.fullName}` : `New message from ${req.learner!.fullName}`,
          parsed.data.body.slice(0, 100),
          req.learner!.fullName,
          th.id,
          now,
        ]
      );

      res.status(201).json({ message: { id, fromMe: true, body: parsed.data.body, createdAt: now } });
    } catch (err) {
      next(err);
    }
  });

  router.post('/inbox/:threadId/action', requireLearnerAuth, async (req: AuthedLearnerRequest, res: Response, next: NextFunction) => {
    try {
      const parsed = dmActionSchema.safeParse(req.body);
      if (!parsed.success) { res.status(400).json({ error: 'Invalid action' }); return; }
      const meId = req.learner!.sub;
      const th = await db.get<any>(`SELECT * FROM dm_threads WHERE id = ? AND (user_a = ? OR user_b = ?)`, [req.params.threadId, meId, meId]);
      if (!th) { res.status(404).json({ error: 'Conversation not found' }); return; }

      const isA = th.user_a === meId;
      const otherId = isA ? th.user_b : th.user_a;

      if (parsed.data.action === 'accept') {
        await db.run(
          isA ? `UPDATE dm_threads SET folder_for_a = 'primary', unread_a = 0 WHERE id = ?` : `UPDATE dm_threads SET folder_for_b = 'primary', unread_b = 0 WHERE id = ?`,
          [th.id]
        );
        res.json({ ok: true, folder: 'primary' });
        return;
      }
      if (parsed.data.action === 'block') {
        const exists = await db.get(`SELECT 1 FROM learner_blocks WHERE blocker_id = ? AND blocked_id = ?`, [meId, otherId]);
        if (!exists) {
          await db.run(`INSERT INTO learner_blocks (blocker_id, blocked_id, created_at) VALUES (?, ?, ?)`, [meId, otherId, new Date().toISOString()]);
        }
      }
      await db.run(`DELETE FROM dm_messages WHERE thread_id = ?`, [th.id]);
      await db.run(`DELETE FROM dm_threads WHERE id = ?`, [th.id]);
      res.json({ ok: true, deleted: true });
    } catch (err) {
      next(err);
    }
  });

  // 9. REAL NOTIFICATIONS (Personal + Admin Broadcasts — Replaces Announcements)
  router.get('/notifications', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const me = getOptionalLearner(req);
      const rows = me
        ? await db.all<any>(
            `SELECT * FROM learner_notifications WHERE recipient_id = ? OR recipient_id IS NULL ORDER BY created_at DESC LIMIT 50`,
            [me.sub]
          )
        : await db.all<any>(`SELECT * FROM learner_notifications WHERE recipient_id IS NULL ORDER BY created_at DESC LIMIT 20`);

      res.json({
        notifications: rows.map(r => ({
          id: r.id,
          type: r.type,
          title: r.title,
          body: r.body,
          actorName: r.actor_name || 'Psycholexicon',
          refId: r.ref_id || null,
          isBroadcast: !r.recipient_id,
          isRead: Boolean(r.is_read),
          createdAt: r.created_at,
        })),
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/notifications/read', requireLearnerAuth, async (req: AuthedLearnerRequest, res: Response, next: NextFunction) => {
    try {
      await db.run(`UPDATE learner_notifications SET is_read = 1 WHERE recipient_id = ?`, [req.learner!.sub]);
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  // 10. REAL CUSTOMER SUPPORT TICKETS & LESSON ISSUE REPORTS
  router.post('/support', requireLearnerAuth, async (req: AuthedLearnerRequest, res: Response, next: NextFunction) => {
    try {
      const parsed = supportSchema.safeParse(req.body);
      if (!parsed.success) { res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid support request' }); return; }
      const d = parsed.data;
      const id = newId('sup');
      const now = new Date().toISOString();
      await db.run(
        `INSERT INTO support_tickets (id, learner_id, learner_email, kind, topic, lesson_ref, app_version, message, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'OPEN', ?)`,
        [id, req.learner!.sub, req.learner!.email, d.kind, d.topic, d.lessonRef || null, d.appVersion || null, d.message, now]
      );
      res.status(201).json({
        ticket: { id, kind: d.kind, topic: d.topic, lessonRef: d.lessonRef || null, message: d.message, status: 'OPEN', createdAt: now },
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/support/mine', requireLearnerAuth, async (req: AuthedLearnerRequest, res: Response, next: NextFunction) => {
    try {
      const rows = await db.all<any>(
        `SELECT id, kind, topic, lesson_ref, message, status, created_at FROM support_tickets WHERE learner_id = ? ORDER BY created_at DESC LIMIT 30`,
        [req.learner!.sub]
      );
      res.json({
        tickets: rows.map(r => ({
          id: r.id,
          kind: r.kind,
          topic: r.topic,
          lessonRef: r.lesson_ref || null,
          message: r.message,
          status: r.status,
          createdAt: r.created_at,
        })),
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
