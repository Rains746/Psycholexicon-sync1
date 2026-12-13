package com.psycholexicon.sync.worker

import android.content.Context
import android.provider.Settings
import androidx.room.Room
import androidx.work.*
import com.psycholexicon.sync.api.SyncApiService
import com.psycholexicon.sync.db.SyncDatabase
import com.psycholexicon.sync.engine.SyncEngine
import com.psycholexicon.sync.engine.SyncResult
import retrofit2.Retrofit
import retrofit2.converter.gson.GsonConverterFactory
import java.io.File
import java.util.concurrent.TimeUnit

class PsycholexiconSyncWorker(
    context: Context,
    params: WorkerParameters
) : CoroutineWorker(context, params) {

    override suspend fun doWork(): Result {
        val baseUrl = inputData.getString(KEY_BASE_URL) ?: return Result.failure()
        val appVersion = inputData.getString(KEY_APP_VERSION) ?: "2.4.0"
        val deviceId = Settings.Secure.getString(applicationContext.contentResolver, Settings.Secure.ANDROID_ID) ?: "android-device"

        val api = Retrofit.Builder()
            .baseUrl(if (baseUrl.endsWith("/")) baseUrl else "$baseUrl/")
            .addConverterFactory(GsonConverterFactory.create())
            .build()
            .create(SyncApiService::class.java)

        val db = Room.databaseBuilder(applicationContext, SyncDatabase::class.java, "psycholexicon_sync.db").build()
        val stagingDir = File(applicationContext.filesDir, "psycholexicon_sync/staging")
        val engine = SyncEngine(api, db.syncDao(), stagingDir, appVersion, deviceId)

        return when (engine.syncNow()) {
            is SyncResult.UpToDate, is SyncResult.Updated -> Result.success()
            is SyncResult.Incompatible -> Result.failure()
            is SyncResult.Failure -> Result.retry()
        }
    }

    companion object {
        const val KEY_BASE_URL = "base_url"
        const val KEY_APP_VERSION = "app_version"

        fun schedulePeriodic(context: Context, baseUrl: String, appVersion: String) {
            val req = PeriodicWorkRequestBuilder<PsycholexiconSyncWorker>(6, TimeUnit.HOURS)
                .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
                .setInputData(workDataOf(KEY_BASE_URL to baseUrl, KEY_APP_VERSION to appVersion))
                .build()
            WorkManager.getInstance(context).enqueueUniquePeriodicWork(
                "psycholexicon_content_sync",
                ExistingPeriodicWorkPolicy.UPDATE,
                req
            )
        }
    }
}
