package com.psycholexicon.sync.engine

import com.google.gson.Gson
import com.google.gson.JsonObject
import com.psycholexicon.sync.api.SyncApiService
import com.psycholexicon.sync.db.*
import kotlinx.coroutines.delay
import java.io.ByteArrayOutputStream
import java.io.File
import java.security.MessageDigest

sealed class SyncResult {
    data class UpToDate(val version: String?) : SyncResult()
    data class Updated(val version: String, val mode: String, val updatedCount: Int) : SyncResult()
    data class Incompatible(val minAppVersion: String) : SyncResult()
    data class Failure(val reason: String) : SyncResult()
}

class SyncEngine(
    private val api: SyncApiService,
    private val dao: SyncDao,
    private val stagingDir: File,
    private val appVersion: String,
    private val deviceId: String
) {
    private val gson = Gson()

    fun sha256Hex(bytes: ByteArray): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(bytes)
        return digest.joinToString("") { "%02x".format(it) }
    }

    suspend fun syncNow(maxRetries: Int = 3): SyncResult {
        val state = dao.getState()
        val currentVersion = state?.activeVersion

        val checkResp = api.checkUpdate(currentVersion, appVersion, deviceId)
        if (!checkResp.isSuccessful) {
            return recordFailure(currentVersion, null, "check", "Check failed HTTP ${checkResp.code()}")
        }
        val check = checkResp.body() ?: return recordFailure(currentVersion, null, "check", "Empty check response")
        if (!check.compatible) {
            dao.insertLog(SyncLogEntity(0, currentVersion, check.latestVersion, "check", "incompatible", 0, "Min app ${check.minAppVersion}", System.currentTimeMillis()))
            return SyncResult.Incompatible(check.minAppVersion ?: "unknown")
        }
        if (!check.updateAvailable || check.latestVersion == null) {
            return SyncResult.UpToDate(currentVersion)
        }

        val manifestResp = api.getManifest(currentVersion, appVersion, deviceId)
        if (!manifestResp.isSuccessful) {
            return recordFailure(currentVersion, check.latestVersion, "manifest", "Manifest failed HTTP ${manifestResp.code()}")
        }
        val manifest = manifestResp.body() ?: return recordFailure(currentVersion, check.latestVersion, "manifest", "Empty manifest")

        val keysToFetch = manifest.resources.map { it.key }
        val keysCsv = if (manifest.syncMode == "incremental" && keysToFetch.isNotEmpty()) keysToFetch.joinToString(",") else null

        if (!stagingDir.exists()) stagingDir.mkdirs()
        val stageFile = File(stagingDir, "bundle_${manifest.version}.part")

        var attempt = 0
        var downloadedBytes: ByteArray? = null
        var expectedSha: String? = null
        var etag: String? = null

        while (attempt < maxRetries && downloadedBytes == null) {
            attempt++
            try {
                val existingSize = if (stageFile.exists()) stageFile.length() else 0L
                val rangeHeader = if (existingSize > 0) "bytes=$existingSize-" else null
                val resp = api.downloadResources(
                    version = manifest.version,
                    keysCsv = keysCsv,
                    appVersion = appVersion,
                    deviceId = deviceId,
                    ifNoneMatch = if (existingSize == 0L) state?.lastEtag else null,
                    rangeHeader = rangeHeader
                )
                if (resp.code() == 304) {
                    return SyncResult.UpToDate(manifest.version)
                }
                if (resp.code() == 200 || resp.code() == 206) {
                    expectedSha = resp.headers()["X-Content-SHA256"]
                    etag = resp.headers()["ETag"]
                    val chunk = resp.body()?.bytes() ?: ByteArray(0)
                    if (resp.code() == 206 && existingSize > 0) {
                        stageFile.appendBytes(chunk)
                    } else {
                        stageFile.writeBytes(chunk)
                    }
                    val fullBytes = stageFile.readBytes()
                    if (expectedSha != null && sha256Hex(fullBytes) != expectedSha) {
                        stageFile.delete()
                        throw IllegalStateException("Checksum mismatch on staged bundle")
                    }
                    downloadedBytes = fullBytes
                } else {
                    throw IllegalStateException("Download HTTP ${resp.code()}")
                }
            } catch (e: Exception) {
                if (attempt >= maxRetries) {
                    return recordFailure(currentVersion, manifest.version, manifest.syncMode, e.message ?: "Download failed")
                }
                delay(1000L * attempt)
            }
        }

        val payloadBytes = downloadedBytes ?: return recordFailure(currentVersion, manifest.version, manifest.syncMode, "No payload")
        val bundleObj = gson.fromJson(String(payloadBytes, Charsets.UTF_8), JsonObject::class.java)
        val resourcesArr = bundleObj.getAsJsonArray("resources")
        val now = System.currentTimeMillis()
        val entities = mutableListOf<SyncedResourceEntity>()

        for (el in resourcesArr) {
            val obj = el.asJsonObject
            val key = obj.get("key").asString
            val type = obj.get("type").asString
            val version = obj.get("version").asInt
            val sha = obj.get("sha256").asString
            val payloadJson = obj.get("payload").toString()
            entities.add(SyncedResourceEntity(key, type, version, sha, payloadJson, now))
        }

        // Atomic Room transaction: never corrupts valid local data
        dao.applyAtomicUpdate(
            upserts = entities,
            deletedKeys = manifest.deletedKeys,
            newState = SyncStateEntity(
                id = 1,
                activeVersion = manifest.version,
                activeChecksum = manifest.checksum,
                lastEtag = etag,
                lastSyncedAt = now,
                lastStatus = "completed",
                lastError = null
            )
        )
        stageFile.delete()
        dao.insertLog(SyncLogEntity(0, currentVersion, manifest.version, manifest.syncMode, "completed", payloadBytes.size.toLong(), null, now))
        return SyncResult.Updated(manifest.version, manifest.syncMode, entities.size)
    }

    suspend fun getOfflineLessonJson(lessonId: String): String? =
        dao.getResource("lesson:$lessonId")?.payloadJson

    private suspend fun recordFailure(from: String?, to: String?, mode: String, reason: String): SyncResult.Failure {
        dao.insertLog(SyncLogEntity(0, from, to, mode, "failed", 0, reason, System.currentTimeMillis()))
        return SyncResult.Failure(reason)
    }
}
