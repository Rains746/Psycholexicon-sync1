import { DatabaseAdapter } from '../db/database';
import { AuthUser, recordAudit } from '../middleware/auth';
import { buildCurrentResourceSnapshots } from './publishEngine';
import { canonicalJson, sha256 } from '../utils/crypto';

export interface GitHubOtaPublishInput {
  announcement?: string;
  repo?: string;
  branch?: string;
  filePath?: string;
}

export interface GitHubOtaPublishResult {
  ok: true;
  version: string;
  checksum: string;
  repo: string;
  branch: string;
  filePath: string;
  commitSha: string;
  commitUrl: string;
}

export async function publishToGitHubOta(
  db: DatabaseAdapter,
  actor: AuthUser,
  input: GitHubOtaPublishInput = {}
): Promise<GitHubOtaPublishResult> {
  const token = (process.env.GITHUB_TOKEN || '').trim();
  if (!token) {
    const err = new Error(
      'GITHUB_TOKEN is not configured on the backend server. Add a fresh GitHub Personal Access Token to your server environment variables.'
    ) as Error & { status?: number };
    err.status = 503;
    throw err;
  }

  const repo = (input.repo || process.env.GITHUB_OTA_REPO || 'Rains746/Psycholexicon-sync1').trim();
  const branch = (input.branch || process.env.GITHUB_OTA_BRANCH || 'main').trim();
  const filePath = (input.filePath || process.env.GITHUB_OTA_PATH || 'ota/remote_content.json').trim();

  const latestRelease = await db.get<{ version: string; checksum: string; published_at: string }>(
    'SELECT version, checksum, published_at FROM releases WHERE status = ? ORDER BY published_at DESC LIMIT 1',
    ['published']
  );

  const snapshots = await buildCurrentResourceSnapshots(db);
  const version = latestRelease?.version || `ota.${new Date().toISOString().slice(0, 10).replace(/-/g, '.')}.${Date.now() % 1000}`;

  const lessons = snapshots.filter((s) => s.type === 'lesson').map((s) => s.payload);
  const questions = snapshots.filter((s) => s.type === 'question').map((s) => s.payload);
  const games = snapshots.filter((s) => s.type === 'game').map((s) => s.payload);
  const curriculum = snapshots.find((s) => s.type === 'curriculum')?.payload ?? {};

  const otaPayload = {
    version,
    publishedAt: latestRelease?.published_at || new Date().toISOString(),
    announcement: (input.announcement || '').trim(),
    announcements: input.announcement?.trim()
      ? [{ id: `ann_${Date.now()}`, text: input.announcement.trim(), createdAt: new Date().toISOString() }]
      : [],
    premiumMcqs: [],
    pricing: {},
    articles: {},
    terms: [],
    syncBundle: {
      checksum: latestRelease?.checksum || sha256(canonicalJson({ lessons, questions, games, curriculum })),
      curriculum,
      lessons,
      questions,
      games,
    },
  };

  const jsonContent = JSON.stringify(otaPayload, null, 2) + '\n';
  const contentBase64 = Buffer.from(jsonContent, 'utf-8').toString('base64');
  const apiUrl = `https://api.github.com/repos/${repo}/contents/${filePath}`;

  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'Content-Type': 'application/json',
    'User-Agent': 'Psycholexicon-Sync-Backend/1.0',
  };

  let existingSha: string | undefined;
  const getResp = await fetch(`${apiUrl}?ref=${encodeURIComponent(branch)}`, { headers });
  if (getResp.status === 200) {
    const existing = (await getResp.json()) as { sha?: string };
    existingSha = existing.sha;
  } else if (getResp.status !== 404) {
    const bodyText = await getResp.text();
    const err = new Error(`GitHub lookup failed (${getResp.status}): ${bodyText.slice(0, 200)}`) as Error & { status?: number };
    err.status = 502;
    throw err;
  }

  const putResp = await fetch(apiUrl, {
    method: 'PUT',
    headers,
    body: JSON.stringify({
      message: `OTA Publish v${version} via Psycholexicon Sync`,
      content: contentBase64,
      branch,
      ...(existingSha ? { sha: existingSha } : {}),
    }),
  });

  if (!putResp.ok) {
    const bodyText = await putResp.text();
    const err = new Error(`GitHub commit failed (${putResp.status}): ${bodyText.slice(0, 200)}`) as Error & { status?: number };
    err.status = 502;
    throw err;
  }

  const putData = (await putResp.json()) as { commit?: { sha?: string; html_url?: string } };
  const commitSha = putData.commit?.sha || '';
  const commitUrl = putData.commit?.html_url || `https://github.com/${repo}/blob/${branch}/${filePath}`;

  await recordAudit(db, actor, 'PUBLISH_GITHUB_OTA', 'ota_manifest', filePath, {
    version,
    repo,
    branch,
    commitSha,
  });

  return {
    ok: true,
    version,
    checksum: otaPayload.syncBundle.checksum,
    repo,
    branch,
    filePath,
    commitSha,
    commitUrl,
  };
}
