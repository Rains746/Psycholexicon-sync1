import { DatabaseAdapter } from '../db/database';
import { compareSemver, newId, sha256 } from '../utils/crypto';
import { ManifestResourceEntry, ReleaseManifest } from './publishEngine';

export async function logSyncEvent(
  db: DatabaseAdapter,
  entry: {
    deviceId: string;
    appVersion: string;
    fromVersion?: string | null;
    toVersion?: string | null;
    syncMode: string;
    status: 'checked' | 'manifest_sent' | 'downloaded' | 'completed' | 'failed' | 'incompatible';
    bytesTransferred?: number;
    errorMessage?: string | null;
  }
): Promise<void> {
  await db.run(
    `INSERT INTO sync_logs (id, device_id, app_version, from_version, to_version, sync_mode, status, bytes_transferred, error_message, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      newId('syn'),
      entry.deviceId || 'anonymous-device',
      entry.appVersion || '1.0.0',
      entry.fromVersion || null,
      entry.toVersion || null,
      entry.syncMode,
      entry.status,
      entry.bytesTransferred || 0,
      entry.errorMessage || null,
      new Date().toISOString(),
    ]
  );
}

export async function checkForUpdate(
  db: DatabaseAdapter,
  params: { currentVersion?: string; appVersion?: string; deviceId?: string }
) {
  const active = await db.get<{
    id: string; version: string; min_app_version: string; checksum: string; published_at: string;
  }>('SELECT id, version, min_app_version, checksum, published_at FROM releases WHERE is_active = 1 LIMIT 1');

  if (!active) {
    return { updateAvailable: false, compatible: true, latestVersion: null, message: 'No published release available yet.' };
  }

  const appVersion = params.appVersion || '1.0.0';
  const compatible = compareSemver(appVersion, active.min_app_version) >= 0;
  const updateAvailable = compatible && (!params.currentVersion || params.currentVersion !== active.version);

  await logSyncEvent(db, {
    deviceId: params.deviceId || 'unknown',
    appVersion,
    fromVersion: params.currentVersion || null,
    toVersion: active.version,
    syncMode: params.currentVersion ? 'incremental' : 'full',
    status: compatible ? 'checked' : 'incompatible',
    errorMessage: compatible ? null : `Requires app >= ${active.min_app_version}`,
  });

  return {
    updateAvailable,
    compatible,
    latestVersion: active.version,
    releaseId: active.id,
    minAppVersion: active.min_app_version,
    checksum: active.checksum,
    publishedAt: active.published_at,
  };
}

export async function getSyncManifest(
  db: DatabaseAdapter,
  params: { fromVersion?: string; appVersion?: string; deviceId?: string }
) {
  const active = await db.get<{ id: string; version: string; min_app_version: string; manifest_json: string; checksum: string }>(
    'SELECT id, version, min_app_version, manifest_json, checksum FROM releases WHERE is_active = 1 LIMIT 1'
  );
  if (!active) {
    const err = new Error('No active published release found.') as Error & { status?: number };
    err.status = 404;
    throw err;
  }

  const appVersion = params.appVersion || '1.0.0';
  if (compareSemver(appVersion, active.min_app_version) < 0) {
    await logSyncEvent(db, {
      deviceId: params.deviceId || 'unknown',
      appVersion,
      fromVersion: params.fromVersion || null,
      toVersion: active.version,
      syncMode: 'check',
      status: 'incompatible',
      errorMessage: `App ${appVersion} < minAppVersion ${active.min_app_version}`,
    });
    const err = new Error(`App version ${appVersion} is incompatible. Minimum required: ${active.min_app_version}`) as Error & { status?: number };
    err.status = 426;
    throw err;
  }

  const activeManifest = JSON.parse(active.manifest_json) as ReleaseManifest;
  let syncMode: 'full' | 'incremental' = 'full';
  let changedResources: ManifestResourceEntry[] = activeManifest.resources;
  const deletedKeys: string[] = [];

  if (params.fromVersion) {
    const prev = await db.get<{ manifest_json: string }>('SELECT manifest_json FROM releases WHERE version = ?', [params.fromVersion]);
    if (prev) {
      syncMode = 'incremental';
      const prevManifest = JSON.parse(prev.manifest_json) as ReleaseManifest;
      const prevMap = new Map(prevManifest.resources.map((r) => [r.key, r.sha256]));
      const activeKeySet = new Set(activeManifest.resources.map((r) => r.key));
      changedResources = activeManifest.resources.filter((r) => prevMap.get(r.key) !== r.sha256);
      for (const prevKey of prevMap.keys()) {
        if (!activeKeySet.has(prevKey)) deletedKeys.push(prevKey);
      }
    }
  }

  await logSyncEvent(db, {
    deviceId: params.deviceId || 'unknown',
    appVersion,
    fromVersion: params.fromVersion || null,
    toVersion: active.version,
    syncMode,
    status: 'manifest_sent',
  });

  return {
    releaseId: active.id,
    version: active.version,
    minAppVersion: active.min_app_version,
    checksum: active.checksum,
    syncMode,
    totalResources: activeManifest.resources.length,
    changedCount: changedResources.length,
    resources: changedResources,
    deletedKeys,
  };
}

export async function getDownloadPayload(
  db: DatabaseAdapter,
  params: { version?: string; keys?: string[]; deviceId?: string; appVersion?: string }
) {
  const rel = params.version
    ? await db.get<{ id: string; version: string; checksum: string }>('SELECT id, version, checksum FROM releases WHERE version = ?', [params.version])
    : await db.get<{ id: string; version: string; checksum: string }>('SELECT id, version, checksum FROM releases WHERE is_active = 1 LIMIT 1');

  if (!rel) {
    const err = new Error('Requested release version not found.') as Error & { status?: number };
    err.status = 404;
    throw err;
  }

  const allResources = await db.all<{
    resource_key: string; resource_type: string; resource_version: number; sha256: string; size_bytes: number; payload_json: string;
  }>('SELECT * FROM release_resources WHERE release_id = ? ORDER BY resource_key ASC', [rel.id]);

  const selected = params.keys && params.keys.length > 0
    ? allResources.filter((r) => params.keys!.includes(r.resource_key))
    : allResources;

  const bundle = {
    releaseId: rel.id,
    version: rel.version,
    manifestChecksum: rel.checksum,
    resourceCount: selected.length,
    resources: selected.map((r) => ({
      key: r.resource_key,
      type: r.resource_type,
      version: r.resource_version,
      sha256: r.sha256,
      sizeBytes: r.size_bytes,
      payload: JSON.parse(r.payload_json),
    })),
  };

  const serialized = Buffer.from(JSON.stringify(bundle), 'utf-8');
  const etag = `"${sha256(serialized)}"`;

  await logSyncEvent(db, {
    deviceId: params.deviceId || 'unknown',
    appVersion: params.appVersion || '1.0.0',
    toVersion: rel.version,
    syncMode: params.keys && params.keys.length > 0 ? 'incremental' : 'full',
    status: 'downloaded',
    bytesTransferred: serialized.length,
  });

  return { bundle, serialized, etag };
}
