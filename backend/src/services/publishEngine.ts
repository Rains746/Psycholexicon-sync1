import { DatabaseAdapter } from '../db/database';
import { AuthUser, recordAudit } from '../middleware/auth';
import { bumpPatchVersion, canonicalJson, newId, sha256 } from '../utils/crypto';
import { validateAllContent } from './validationEngine';

export interface ManifestResourceEntry {
  key: string;
  type: 'curriculum' | 'lesson' | 'question' | 'game';
  version: number;
  sha256: string;
  sizeBytes: number;
}

export interface ReleaseManifest {
  releaseId: string;
  version: string;
  publishedAt: string;
  minAppVersion: string;
  checksum: string;
  resources: ManifestResourceEntry[];
}

export async function buildCurrentResourceSnapshots(db: DatabaseAdapter): Promise<
  Array<{ key: string; type: 'curriculum' | 'lesson' | 'question' | 'game'; version: number; payload: unknown; payloadJson: string; sha256: string; sizeBytes: number }>
> {
  const categories = await db.all('SELECT * FROM categories WHERE status != ? ORDER BY display_order ASC', ['archived']);
  const stages = await db.all('SELECT * FROM stages WHERE status != ? ORDER BY display_order ASC', ['archived']);
  const units = await db.all('SELECT * FROM units WHERE status != ? ORDER BY display_order ASC', ['archived']);
  const parts = await db.all('SELECT * FROM parts WHERE status != ? ORDER BY display_order ASC', ['archived']);
  const lessons = await db.all<{ id: string; part_id: string; content_version: number; sections_json: string; [k: string]: unknown }>('SELECT * FROM lessons WHERE status != ?', ['archived']);
  const questions = await db.all<{ id: string; version: number; options_json: string; correct_answer_json: string; topic_tags_json: string; [k: string]: unknown }>('SELECT * FROM questions WHERE status != ?', ['archived']);
  const games = await db.all<{ id: string; game_mode: string; version: number; [k: string]: unknown }>('SELECT * FROM game_configs WHERE enabled = 1');

  const snapshots: Array<{ key: string; type: 'curriculum' | 'lesson' | 'question' | 'game'; version: number; payload: unknown; payloadJson: string; sha256: string; sizeBytes: number }> = [];

  const curriculumPayload = { categories, stages, units, parts };
  const curJson = canonicalJson(curriculumPayload);
  snapshots.push({
    key: 'curriculum:tree',
    type: 'curriculum',
    version: 1,
    payload: curriculumPayload,
    payloadJson: curJson,
    sha256: sha256(curJson),
    sizeBytes: Buffer.byteLength(curJson, 'utf-8'),
  });

  for (const l of lessons) {
    const payload = { ...l, sections: JSON.parse(l.sections_json) };
    delete (payload as Record<string, unknown>).sections_json;
    const pj = canonicalJson(payload);
    snapshots.push({
      key: `lesson:${l.id}`,
      type: 'lesson',
      version: Number(l.content_version || 1),
      payload,
      payloadJson: pj,
      sha256: sha256(pj),
      sizeBytes: Buffer.byteLength(pj, 'utf-8'),
    });
  }

  for (const q of questions) {
    const payload = {
      ...q,
      options: JSON.parse(q.options_json),
      correct_answer: JSON.parse(q.correct_answer_json),
      topic_tags: JSON.parse(q.topic_tags_json),
    };
    delete (payload as Record<string, unknown>).options_json;
    delete (payload as Record<string, unknown>).correct_answer_json;
    delete (payload as Record<string, unknown>).topic_tags_json;
    const pj = canonicalJson(payload);
    snapshots.push({
      key: `question:${q.id}`,
      type: 'question',
      version: Number(q.version || 1),
      payload,
      payloadJson: pj,
      sha256: sha256(pj),
      sizeBytes: Buffer.byteLength(pj, 'utf-8'),
    });
  }

  for (const g of games) {
    const pj = canonicalJson(g);
    snapshots.push({
      key: `game:${g.game_mode}`,
      type: 'game',
      version: Number(g.version || 1),
      payload: g,
      payloadJson: pj,
      sha256: sha256(pj),
      sizeBytes: Buffer.byteLength(pj, 'utf-8'),
    });
  }

  snapshots.sort((a, b) => a.key.localeCompare(b.key));
  return snapshots;
}

export async function publishRelease(
  db: DatabaseAdapter,
  user: AuthUser,
  options: { version?: string; minAppVersion?: string; releaseNotes?: string } = {}
) {
  const report = await validateAllContent(db);
  if (!report.canPublish) {
    const err = new Error(`Publishing blocked: ${report.summary.errors} validation error(s) must be resolved first.`) as Error & { status?: number; report?: unknown };
    err.status = 422;
    err.report = report;
    throw err;
  }

  const latest = await db.get<{ id: string; version: string; manifest_json: string }>(
    'SELECT id, version, manifest_json FROM releases ORDER BY published_at DESC LIMIT 1'
  );
  const nextVersion = options.version?.trim() || bumpPatchVersion(latest?.version || null);
  const minAppVersion = options.minAppVersion?.trim() || '1.0.0';

  const existingVer = await db.get('SELECT id FROM releases WHERE version = ?', [nextVersion]);
  if (existingVer) {
    const err = new Error(`Version "${nextVersion}" already exists (versions are immutable).`) as Error & { status?: number };
    err.status = 409;
    throw err;
  }

  // Mark published items as published
  await db.run("UPDATE categories SET status = 'published' WHERE status = 'draft'");
  await db.run("UPDATE stages SET status = 'published' WHERE status = 'draft'");
  await db.run("UPDATE units SET status = 'published' WHERE status = 'draft'");
  await db.run("UPDATE parts SET status = 'published' WHERE status = 'draft'");
  await db.run("UPDATE lessons SET status = 'published' WHERE status IN ('draft', 'in_review')");
  await db.run("UPDATE questions SET status = 'published' WHERE status = 'draft'");

  const snapshots = await buildCurrentResourceSnapshots(db);
  const prevMap = new Map<string, string>();
  if (latest) {
    const prevManifest = JSON.parse(latest.manifest_json) as ReleaseManifest;
    for (const r of prevManifest.resources) prevMap.set(r.key, r.sha256);
  }

  const changedResources: string[] = [];
  for (const s of snapshots) {
    if (prevMap.get(s.key) !== s.sha256) changedResources.push(s.key);
  }
  const curKeys = new Set(snapshots.map((s) => s.key));
  for (const prevKey of prevMap.keys()) {
    if (!curKeys.has(prevKey)) changedResources.push(`deleted:${prevKey}`);
  }

  const releaseId = newId('rel');
  const publishedAt = new Date().toISOString();
  const manifestResources: ManifestResourceEntry[] = snapshots.map((s) => ({
    key: s.key,
    type: s.type,
    version: s.version,
    sha256: s.sha256,
    sizeBytes: s.sizeBytes,
  }));
  const checksum = sha256(canonicalJson(manifestResources));
  const manifest: ReleaseManifest = {
    releaseId,
    version: nextVersion,
    publishedAt,
    minAppVersion,
    checksum,
    resources: manifestResources,
  };

  // Mark previous active release as superseded
  await db.run('UPDATE releases SET is_active = 0, status = ? WHERE is_active = 1', ['superseded']);

  await db.run(
    `INSERT INTO releases (id, version, status, is_active, min_app_version, manifest_json, changed_resources_json, checksum, previous_version_id, rollback_from_version, release_notes, published_by, published_at)
     VALUES (?, ?, 'published', 1, ?, ?, ?, ?, ?, NULL, ?, ?, ?)`,
    [
      releaseId,
      nextVersion,
      minAppVersion,
      JSON.stringify(manifest),
      JSON.stringify(changedResources),
      checksum,
      latest?.id || null,
      options.releaseNotes || '',
      user.email,
      publishedAt,
    ]
  );

  for (const s of snapshots) {
    await db.run(
      `INSERT INTO release_resources (id, release_id, resource_key, resource_type, resource_version, sha256, size_bytes, payload_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [newId('rres'), releaseId, s.key, s.type, s.version, s.sha256, s.sizeBytes, s.payloadJson]
    );
  }



  await recordAudit(db, user, 'PUBLISH_RELEASE', 'release', releaseId, { version: nextVersion, changedCount: changedResources.length });

  return { releaseId, version: nextVersion, checksum, minAppVersion, publishedAt, changedResources, resourceCount: snapshots.length };
}

export async function compareReleases(db: DatabaseAdapter, fromVersion: string, toVersion: string) {
  const fromRel = await db.get<{ version: string; manifest_json: string }>('SELECT version, manifest_json FROM releases WHERE version = ?', [fromVersion]);
  const toRel = await db.get<{ version: string; manifest_json: string }>('SELECT version, manifest_json FROM releases WHERE version = ?', [toVersion]);
  if (!fromRel || !toRel) {
    const err = new Error('One or both release versions were not found.') as Error & { status?: number };
    err.status = 404;
    throw err;
  }
  const fromM = JSON.parse(fromRel.manifest_json) as ReleaseManifest;
  const toM = JSON.parse(toRel.manifest_json) as ReleaseManifest;
  const fromMap = new Map(fromM.resources.map((r) => [r.key, r.sha256]));
  const toMap = new Map(toM.resources.map((r) => [r.key, r.sha256]));

  const added: string[] = [];
  const modified: string[] = [];
  const removed: string[] = [];

  for (const [k, hash] of toMap.entries()) {
    if (!fromMap.has(k)) added.push(k);
    else if (fromMap.get(k) !== hash) modified.push(k);
  }
  for (const k of fromMap.keys()) {
    if (!toMap.has(k)) removed.push(k);
  }

  return { fromVersion, toVersion, added, modified, removed, totalChanges: added.length + modified.length + removed.length };
}

export async function rollbackRelease(db: DatabaseAdapter, targetVersion: string, user: AuthUser, notes = '') {
  const target = await db.get<{
    id: string; version: string; min_app_version: string; manifest_json: string; checksum: string;
  }>('SELECT * FROM releases WHERE version = ?', [targetVersion]);
  if (!target) {
    const err = new Error(`Target release version "${targetVersion}" not found.`) as Error & { status?: number };
    err.status = 404;
    throw err;
  }

  const latest = await db.get<{ id: string; version: string }>('SELECT id, version FROM releases ORDER BY published_at DESC LIMIT 1');
  const newVersion = bumpPatchVersion(latest?.version || target.version);
  const newReleaseId = newId('rel');
  const publishedAt = new Date().toISOString();

  const targetResources = await db.all<{
    resource_key: string; resource_type: string; resource_version: number; sha256: string; size_bytes: number; payload_json: string;
  }>('SELECT * FROM release_resources WHERE release_id = ?', [target.id]);

  const parsedTargetManifest = JSON.parse(target.manifest_json) as ReleaseManifest;
  const newManifest: ReleaseManifest = {
    releaseId: newReleaseId,
    version: newVersion,
    publishedAt,
    minAppVersion: target.min_app_version,
    checksum: target.checksum,
    resources: parsedTargetManifest.resources,
  };

  await db.run("UPDATE releases SET is_active = 0, status = 'rolled_back' WHERE is_active = 1");

  await db.run(
    `INSERT INTO releases (id, version, status, is_active, min_app_version, manifest_json, changed_resources_json, checksum, previous_version_id, rollback_from_version, release_notes, published_by, published_at)
     VALUES (?, ?, 'published', 1, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      newReleaseId,
      newVersion,
      target.min_app_version,
      JSON.stringify(newManifest),
      JSON.stringify(targetResources.map((r) => r.resource_key)),
      target.checksum,
      latest?.id || null,
      target.version,
      notes || `Rollback to ${target.version}`,
      user.email,
      publishedAt,
    ]
  );

  for (const r of targetResources) {
    await db.run(
      `INSERT INTO release_resources (id, release_id, resource_key, resource_type, resource_version, sha256, size_bytes, payload_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [newId('rres'), newReleaseId, r.resource_key, r.resource_type, r.resource_version, r.sha256, r.size_bytes, r.payload_json]
    );
  }

  await recordAudit(db, user, 'ROLLBACK_RELEASE', 'release', newReleaseId, { rolledBackTo: targetVersion, newVersion });

  return { releaseId: newReleaseId, version: newVersion, rolledBackTo: targetVersion, checksum: target.checksum, publishedAt };
}
