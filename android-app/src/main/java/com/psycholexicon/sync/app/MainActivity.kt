package com.psycholexicon.sync.app

import android.content.Intent
import android.graphics.Color
import android.graphics.Typeface
import android.net.Uri
import android.os.Bundle
import android.provider.Settings
import android.view.Gravity
import android.widget.*
import androidx.appcompat.app.AppCompatActivity
import androidx.lifecycle.lifecycleScope
import androidx.room.Room
import com.google.gson.Gson
import com.google.gson.JsonObject
import com.psycholexicon.sync.api.SyncApiService
import com.psycholexicon.sync.db.SyncDatabase
import com.psycholexicon.sync.engine.SyncEngine
import com.psycholexicon.sync.engine.SyncResult
import com.psycholexicon.sync.worker.PsycholexiconSyncWorker
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import retrofit2.Retrofit
import retrofit2.converter.gson.GsonConverterFactory
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

class MainActivity : AppCompatActivity() {

    private lateinit var db: SyncDatabase
    private lateinit var urlInput: EditText
    private lateinit var statusText: TextView
    private lateinit var statsText: TextView
    private lateinit var contentList: LinearLayout
    private lateinit var syncButton: Button
    private val gson = Gson()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        db = Room.databaseBuilder(
            applicationContext,
            SyncDatabase::class.java,
            "psycholexicon_sync.db"
        ).build()

        val prefs = getSharedPreferences("psycholexicon_sync_prefs", MODE_PRIVATE)
        val savedUrl = prefs.getString("server_url", "https://sync.psycholexicon.app") ?: "https://sync.psycholexicon.app"

        val rootScroll = ScrollView(this).apply {
            setBackgroundColor(Color.parseColor("#0F172A"))
        }

        val container = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(48, 64, 48, 64)
        }

        val title = TextView(this).apply {
            text = "Psycholexicon Sync"
            textSize = 26f
            typeface = Typeface.DEFAULT_BOLD
            setTextColor(Color.WHITE)
        }

        val subtitle = TextView(this).apply {
            text = "Centralized Offline Content Sync & Reader"
            textSize = 14f
            setTextColor(Color.parseColor("#94A3B8"))
            setPadding(0, 8, 0, 32)
        }

        val urlLabel = TextView(this).apply {
            text = "Sync Backend Server URL"
            textSize = 13f
            setTextColor(Color.parseColor("#CBD5E1"))
            setPadding(0, 0, 0, 8)
        }

        urlInput = EditText(this).apply {
            setText(savedUrl)
            hint = "https://your-sync-server.example.com"
            setTextColor(Color.WHITE)
            setHintTextColor(Color.parseColor("#64748B"))
            setBackgroundColor(Color.parseColor("#1E293B"))
            setPadding(28, 24, 28, 24)
            isSingleLine = true
        }

        syncButton = Button(this).apply {
            text = "Sync Now"
            setBackgroundColor(Color.parseColor("#6366F1"))
            setTextColor(Color.WHITE)
            setPadding(24, 28, 24, 28)
        }

        val dashboardButton = Button(this).apply {
            text = "Open Admin Dashboard"
            setBackgroundColor(Color.parseColor("#1E293B"))
            setTextColor(Color.parseColor("#E2E8F0"))
            setPadding(24, 24, 24, 24)
        }

        statusText = TextView(this).apply {
            text = "Ready. Enter your Sync Backend URL and tap Sync Now."
            textSize = 14f
            setTextColor(Color.parseColor("#38BDF8"))
            setBackgroundColor(Color.parseColor("#1E293B"))
            setPadding(28, 24, 28, 24)
        }

        statsText = TextView(this).apply {
            text = "Loading local offline database..."
            textSize = 14f
            setTextColor(Color.parseColor("#E2E8F0"))
            setBackgroundColor(Color.parseColor("#1E293B"))
            setPadding(28, 24, 28, 24)
        }

        val offlineHeader = TextView(this).apply {
            text = "Offline Synced Lessons & Questions"
            textSize = 18f
            typeface = Typeface.DEFAULT_BOLD
            setTextColor(Color.WHITE)
            setPadding(0, 32, 0, 12)
        }

        contentList = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
        }

        fun addSpacer(dp: Int = 16) {
            container.addView(Space(this).apply {
                layoutParams = LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT,
                    (dp * resources.displayMetrics.density).toInt()
                )
            })
        }

        container.addView(title)
        container.addView(subtitle)
        container.addView(urlLabel)
        container.addView(urlInput)
        addSpacer(14)
        container.addView(syncButton)
        addSpacer(10)
        container.addView(dashboardButton)
        addSpacer(16)
        container.addView(statusText)
        addSpacer(12)
        container.addView(statsText)
        container.addView(offlineHeader)
        container.addView(contentList)

        rootScroll.addView(container)
        setContentView(rootScroll)

        syncButton.setOnClickListener {
            val rawUrl = urlInput.text.toString().trim()
            if (!rawUrl.startsWith("http://") && !rawUrl.startsWith("https://")) {
                statusText.text = "Please enter a valid http:// or https:// server URL."
                return@setOnClickListener
            }
            prefs.edit().putString("server_url", rawUrl).apply()
            runSync(rawUrl)
        }

        dashboardButton.setOnClickListener {
            val rawUrl = urlInput.text.toString().trim()
            if (rawUrl.startsWith("http://") || rawUrl.startsWith("https://")) {
                startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(rawUrl)))
            } else {
                Toast.makeText(this, "Enter a valid URL first", Toast.LENGTH_SHORT).show()
            }
        }

        refreshOfflineSummary()
    }

    private fun runSync(baseUrl: String) {
        syncButton.isEnabled = false
        statusText.text = "Checking for content updates from $baseUrl..."

        lifecycleScope.launch {
            val result = withContext(Dispatchers.IO) {
                try {
                    val normalizedUrl = if (baseUrl.endsWith("/")) baseUrl else "$baseUrl/"
                    val api = Retrofit.Builder()
                        .baseUrl(normalizedUrl)
                        .addConverterFactory(GsonConverterFactory.create())
                        .build()
                        .create(SyncApiService::class.java)

                    val deviceId = Settings.Secure.getString(
                        applicationContext.contentResolver,
                        Settings.Secure.ANDROID_ID
                    ) ?: "android-device"

                    val stagingDir = File(filesDir, "psycholexicon_sync/staging")
                    val engine = SyncEngine(api, db.syncDao(), stagingDir, "1.0.0", deviceId)
                    val res = engine.syncNow()
                    PsycholexiconSyncWorker.schedulePeriodic(applicationContext, normalizedUrl, "1.0.0")
                    res
                } catch (e: Exception) {
                    SyncResult.Failure(e.message ?: "Network error")
                }
            }

            statusText.text = when (result) {
                is SyncResult.UpToDate -> "Already up to date (Version: ${result.version ?: "none"})."
                is SyncResult.Updated -> "Synced version ${result.version} (${result.mode}, ${result.updatedCount} resources updated)."
                is SyncResult.Incompatible -> "App update required: server requires app version >= ${result.minAppVersion}."
                is SyncResult.Failure -> "Sync failed: ${result.reason}"
            }
            syncButton.isEnabled = true
            refreshOfflineSummary()
        }
    }

    private fun refreshOfflineSummary() {
        lifecycleScope.launch {
            val summary = withContext(Dispatchers.IO) {
                val dao = db.syncDao()
                val state = dao.getState()
                val lessons = dao.getResourcesByType("lesson")
                val questions = dao.getResourcesByType("question")
                val games = dao.getResourcesByType("game")
                Triple(state, lessons, Pair(questions.size, games.size))
            }

            val state = summary.first
            val lessons = summary.second
            val qCount = summary.third.first
            val gCount = summary.third.second

            val formattedTime = if (state != null && state.lastSyncedAt > 0L) {
                SimpleDateFormat("yyyy-MM-dd HH:mm", Locale.getDefault()).format(Date(state.lastSyncedAt))
            } else {
                "Never"
            }

            statsText.text = buildString {
                appendLine("Active Content Version: ${state?.activeVersion ?: "Not synced yet"}")
                appendLine("Last Synced: $formattedTime")
                appendLine("Offline Lessons: ${lessons.size}")
                appendLine("Offline Questions: $qCount")
                append("Game Configs: $gCount")
            }

            contentList.removeAllViews()
            if (lessons.isEmpty()) {
                contentList.addView(TextView(this@MainActivity).apply {
                    text = "No offline lessons yet. Connect to your Psycholexicon Sync backend and tap Sync Now."
                    setTextColor(Color.parseColor("#94A3B8"))
                    setPadding(0, 8, 0, 8)
                })
            } else {
                for (item in lessons.take(25)) {
                    val titleStr = try {
                        gson.fromJson(item.payloadJson, JsonObject::class.java)
                            .get("title")?.asString ?: item.resourceKey
                    } catch (_: Exception) {
                        item.resourceKey
                    }
                    val card = TextView(this@MainActivity).apply {
                        text = "$titleStr  (v${item.resourceVersion})"
                        textSize = 15f
                        setTextColor(Color.WHITE)
                        setBackgroundColor(Color.parseColor("#1E293B"))
                        setPadding(28, 24, 28, 24)
                        gravity = Gravity.CENTER_VERTICAL
                    }
                    val lp = LinearLayout.LayoutParams(
                        LinearLayout.LayoutParams.MATCH_PARENT,
                        LinearLayout.LayoutParams.WRAP_CONTENT
                    ).apply { bottomMargin = 16 }
                    contentList.addView(card, lp)
                }
            }
        }
    }
}
