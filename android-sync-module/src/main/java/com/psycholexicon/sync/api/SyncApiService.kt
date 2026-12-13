package com.psycholexicon.sync.api

import okhttp3.ResponseBody
import retrofit2.Response
import retrofit2.http.GET
import retrofit2.http.Header
import retrofit2.http.Query

data class SyncCheckResponse(
    val updateAvailable: Boolean,
    val compatible: Boolean,
    val latestVersion: String?,
    val releaseId: String?,
    val minAppVersion: String?,
    val checksum: String?,
    val publishedAt: String?
)

data class ManifestResource(
    val key: String,
    val type: String,
    val version: Int,
    val sha256: String,
    val sizeBytes: Long
)

data class SyncManifestResponse(
    val releaseId: String,
    val version: String,
    val minAppVersion: String,
    val checksum: String,
    val syncMode: String,
    val totalResources: Int,
    val changedCount: Int,
    val resources: List<ManifestResource>,
    val deletedKeys: List<String>
)

interface SyncApiService {
    @GET("api/v1/sync/check")
    suspend fun checkUpdate(
        @Query("currentVersion") currentVersion: String?,
        @Query("appVersion") appVersion: String,
        @Header("X-Device-Id") deviceId: String
    ): Response<SyncCheckResponse>

    @GET("api/v1/sync/manifest")
    suspend fun getManifest(
        @Query("fromVersion") fromVersion: String?,
        @Query("appVersion") appVersion: String,
        @Header("X-Device-Id") deviceId: String
    ): Response<SyncManifestResponse>

    @GET("api/v1/sync/download")
    suspend fun downloadResources(
        @Query("version") version: String,
        @Query("keys") keysCsv: String?,
        @Query("appVersion") appVersion: String,
        @Header("X-Device-Id") deviceId: String,
        @Header("If-None-Match") ifNoneMatch: String? = null,
        @Header("Range") rangeHeader: String? = null
    ): Response<ResponseBody>
}
