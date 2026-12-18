package com.psycholexicon.sync.app

import android.annotation.SuppressLint
import android.app.ActivityManager
import android.Manifest
import android.app.AlertDialog
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.pm.PackageManager
import androidx.core.app.ActivityCompat
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import android.content.Context
import android.content.Intent
import android.content.pm.ActivityInfo
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.provider.Settings
import android.view.KeyEvent
import android.view.View
import android.webkit.JavascriptInterface
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import androidx.activity.result.contract.ActivityResultContracts
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.*
import androidx.activity.OnBackPressedCallback
import androidx.appcompat.app.AppCompatActivity
import androidx.lifecycle.lifecycleScope
import androidx.room.Room
import com.google.gson.Gson
import com.psycholexicon.sync.api.SyncApiService
import com.psycholexicon.sync.db.SyncDatabase
import com.psycholexicon.sync.engine.SyncEngine
import com.psycholexicon.sync.engine.SyncResult
import com.psycholexicon.sync.worker.PsycholexiconSyncWorker
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import retrofit2.Retrofit
import retrofit2.converter.gson.GsonConverterFactory
import java.io.BufferedReader
import java.io.File
import java.io.FileOutputStream
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.URL
import java.nio.charset.StandardCharsets
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

class MainActivity : AppCompatActivity() {

    companion object {
        private const val KEY_OTA_VERSION = "ota_version"
        private const val BUNDLED_ASSET_VERSION = "2026.12.17.53"
        private const val NOTIF_CHANNEL_ID = "psycholexicon_alerts"
        private const val REQ_POST_NOTIFICATIONS = 4091
        private const val OTA_MANIFEST_URL =
            "https://raw.githubusercontent.com/Rains746/Psycholexicon-sync1/main/ota/remote_content.json"
        private const val KEY_CURRICULUM_VERSION = "ota_curriculum_version"
        private const val OTA_INDEX_URL =
            "https://raw.githubusercontent.com/Rains746/Psycholexicon-sync1/main/ota/index.html"
        private const val OTA_CURRICULUM_URL =
            "https://raw.githubusercontent.com/Rains746/Psycholexicon-sync1/main/ota/curriculum-bundle.js"
    }

    private lateinit var webView: WebView
    private var filePathCallback: ValueCallback<Array<Uri>>? = null
    private val fileChooserLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        val cb = filePathCallback
        filePathCallback = null
        if (cb == null) return@registerForActivityResult
        val parsed = WebChromeClient.FileChooserParams.parseResult(result.resultCode, result.data)
        val uris = when {
            parsed != null && parsed.isNotEmpty() -> parsed
            result.resultCode == RESULT_OK && result.data?.data != null -> arrayOf(result.data!!.data!!)
            else -> null
        }
        cb.onReceiveValue(uris)
    }
    private lateinit var db: SyncDatabase
    private val gson = Gson()
    @Volatile
    private var sprintLocked = false
    @Volatile
    private var previousInterruptionFilter: Int? = null
    @Volatile
    private var dndModifiedByApp = false
    private var secretTapCount = 0
    private var lastSecretTapMs = 0L
    @Volatile
    private var cachedSyncStatusJson: String = "{}"
    @Volatile
    private var cachedOfflineLessonsJson: String = "[]"
    @Volatile
    private var cachedOfflineQuestionsJson: String = "[]"

    private val prefs by lazy {
        getSharedPreferences("psycholexicon_sync_prefs", MODE_PRIVATE)
    }

    private fun getServerUrl(): String =
        prefs.getString("server_url", "")?.trim().orEmpty()

        private fun isVersionOlder(a: String, b: String): Boolean {
        val pa = a.trim().split(".").mapNotNull { it.toIntOrNull() }
        val pb = b.trim().split(".").mapNotNull { it.toIntOrNull() }
        val maxLen = maxOf(pa.size, pb.size)
        for (i in 0 until maxLen) {
            val va = pa.getOrElse(i) { 0 }
            val vb = pb.getOrElse(i) { 0 }
            if (va != vb) return va < vb
        }
        return false
    }

private fun getOtaVersion(): String =
        prefs.getString(KEY_OTA_VERSION, "bundled")?.trim().orEmpty().ifEmpty { "bundled" }

    private fun getDeviceIdSafe(): String = try {
        Settings.Secure.getString(contentResolver, Settings.Secure.ANDROID_ID) ?: "android-unknown"
    } catch (_: Exception) {
        "android-unknown"
    }

    private fun getOtaDir(): File {
        val dir = File(filesDir, "ota")
        if (!dir.exists()) dir.mkdirs()
        return dir
    }

    private fun ensureOfflineLucideInOtaDir() {
        val assetFiles = listOf("lucide.min.js", "curriculum-bundle.js", "cbt-quest-data.js")
        for (name in assetFiles) {
            try {
                val target = File(getOtaDir(), name)
                if (target.exists() && target.length() > 10000L) continue
                assets.open(name).use { input ->
                    FileOutputStream(target).use { output ->
                        input.copyTo(output)
                    }
                }
            } catch (_: Exception) {}
        }
    }

    private fun refreshSyncBridgeCache() {
        lifecycleScope.launch(Dispatchers.IO) {
            try {
                val state = db.syncDao().getState()
                val lessonItems = db.syncDao().getResourcesByType("lesson").map { it.payloadJson }
                val questionItems = db.syncDao().getResourcesByType("question").map { it.payloadJson }
                cachedOfflineLessonsJson = "[${lessonItems.joinToString(",")}]"
                cachedOfflineQuestionsJson = "[${questionItems.joinToString(",")}]"
                cachedSyncStatusJson = gson.toJson(
                    mapOf(
                        "otaVersion" to getOtaVersion(),
                        "activeVersion" to state?.activeVersion,
                        "lastSyncedAt" to (state?.lastSyncedAt ?: 0L),
                        "lastStatus" to (state?.lastStatus ?: "idle"),
                        "lessonsCount" to lessonItems.size,
                        "questionsCount" to questionItems.size,
                        "serverUrl" to getServerUrl()
                    )
                )
            } catch (_: Exception) {}
        }
    }

    private fun fetchUrlText(urlStr: String): String? {
        val conn = (URL(urlStr).openConnection() as HttpURLConnection).apply {
            connectTimeout = 8000
            readTimeout = 60000
            setRequestProperty("Cache-Control", "no-cache")
        }
        return try {
            if (conn.responseCode != 200) return null
            BufferedReader(InputStreamReader(conn.inputStream, StandardCharsets.UTF_8)).use { br ->
                br.readText()
            }
        } finally {
            conn.disconnect()
        }
    }

    private fun checkAndApplyGitHubOta(showToast: Boolean) {
        lifecycleScope.launch(Dispatchers.IO) {
            try {
                val manifestStr = fetchUrlText("$OTA_MANIFEST_URL?t=${System.currentTimeMillis()}")
                if (manifestStr.isNullOrBlank()) {
                    if (showToast) {
                        withContext(Dispatchers.Main) {
                            Toast.makeText(this@MainActivity, "OTA manifest unreachable", Toast.LENGTH_SHORT).show()
                        }
                    }
                    return@launch
                }
                val json = JSONObject(manifestStr)
                val remoteVersion = json.optString("version", "").trim()
                if (remoteVersion.isEmpty()) return@launch

                val localVersion = prefs.getString(KEY_OTA_VERSION, "") ?: ""
                val otaIndex = File(getOtaDir(), "index.html")
                if (remoteVersion == localVersion && otaIndex.exists() && otaIndex.length() > 50000L) {
                    if (showToast) {
                        withContext(Dispatchers.Main) {
                            Toast.makeText(this@MainActivity, "OTA already up to date (v$remoteVersion)", Toast.LENGTH_SHORT).show()
                        }
                    }
                    return@launch
                }

                val html = fetchUrlText("$OTA_INDEX_URL?v=$remoteVersion")
                if (html == null || html.length < 50000 || !html.contains("<!DOCTYPE html>") || !html.contains("</html>")) {
                    if (showToast) {
                        withContext(Dispatchers.Main) {
                            Toast.makeText(this@MainActivity, "OTA download failed validation", Toast.LENGTH_SHORT).show()
                        }
                    }
                    return@launch
                }

                ensureOfflineLucideInOtaDir()
        refreshSyncBridgeCache()
                val remoteCurrVer = json.optString("curriculum_version", "").trim()
                val localCurrVer = prefs.getString(KEY_CURRICULUM_VERSION, "") ?: ""
                val currFile = File(getOtaDir(), "curriculum-bundle.js")
                if (remoteCurrVer.isNotEmpty() && (remoteCurrVer != localCurrVer || !currFile.exists() || currFile.length() < 100000L)) {
                    val currJs = fetchUrlText("$OTA_CURRICULUM_URL?v=$remoteCurrVer")
                    if (currJs != null && currJs.length > 100000 && currJs.contains("__PL_CURRICULUM_GZ_B64")) {
                        val currTmp = File(getOtaDir(), "curriculum-bundle.js.tmp")
                        currTmp.writeText(currJs, StandardCharsets.UTF_8)
                        if (currTmp.renameTo(currFile)) {
                            prefs.edit().putString(KEY_CURRICULUM_VERSION, remoteCurrVer).apply()
                        }
                    }
                }
                val tmp = File(getOtaDir(), "index.html.tmp")
                tmp.writeText(html, StandardCharsets.UTF_8)
                if (tmp.renameTo(otaIndex)) {
                    prefs.edit().putString(KEY_OTA_VERSION, remoteVersion).apply()
                    withContext(Dispatchers.Main) {
                        if (showToast) {
                            Toast.makeText(this@MainActivity, "Updated via OTA to v$remoteVersion", Toast.LENGTH_LONG).show()
                        }
                        if (::webView.isInitialized && !sprintLocked) {
                            if (showToast) {
                                webView.loadUrl("file://${otaIndex.absolutePath}")
                            } else {
                                webView.evaluateJavascript("(function(){return window.__PM_IS_SAFE_FOR_OTA_RELOAD ? window.__PM_IS_SAFE_FOR_OTA_RELOAD() : false;})()") { res ->
                                    if (res == "true") {
                                        webView.loadUrl("file://${otaIndex.absolutePath}")
                                    } else {
                                        Toast.makeText(this@MainActivity, "Update v$remoteVersion ready — applies on next launch", Toast.LENGTH_SHORT).show()
                                    }
                                }
                            }
                        }
                    }
                }
            } catch (e: Exception) {
                if (showToast) {
                    withContext(Dispatchers.Main) {
                        Toast.makeText(this@MainActivity, "OTA error: ${e.message}", Toast.LENGTH_SHORT).show()
                    }
                }
            }
        }
    }

    inner class FocusBridge {
        @JavascriptInterface
        fun getStatusJson(): String {
            var dndOn = false
            var dndPermission = false
            var pinned = false
            try {
                val nm = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
                if (nm != null) {
                    dndPermission = nm.isNotificationPolicyAccessGranted
                    val filter = nm.currentInterruptionFilter
                    dndOn = filter != NotificationManager.INTERRUPTION_FILTER_ALL &&
                        filter != NotificationManager.INTERRUPTION_FILTER_UNKNOWN
                }
            } catch (_: Exception) {}
            try {
                val am = getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
                if (am != null) {
                    pinned = am.lockTaskModeState != ActivityManager.LOCK_TASK_MODE_NONE
                }
            } catch (_: Exception) {}
            return "{\"dndOn\":$dndOn,\"dndPermission\":$dndPermission,\"pinned\":$pinned}"
        }

        @JavascriptInterface
        fun getDeviceId(): String = getDeviceIdSafe()

        @JavascriptInterface
        fun enableDnd() {
            runOnUiThread {
                try {
                    val nm = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return@runOnUiThread
                    if (!nm.isNotificationPolicyAccessGranted) {
                        Toast.makeText(
                            this@MainActivity,
                            "Grant Do Not Disturb access to Psycholexicon, then return",
                            Toast.LENGTH_LONG
                        ).show()
                        startActivity(Intent(Settings.ACTION_NOTIFICATION_POLICY_ACCESS_SETTINGS))
                    } else {
                        val current = nm.currentInterruptionFilter
                        if (current == NotificationManager.INTERRUPTION_FILTER_ALL) {
                            previousInterruptionFilter = current
                            dndModifiedByApp = true
                            nm.setInterruptionFilter(NotificationManager.INTERRUPTION_FILTER_PRIORITY)
                        }
                        notifyFocusStatusChanged()
                    }
                } catch (e: Exception) {
                    Toast.makeText(this@MainActivity, "Could not enable DND: ${e.message}", Toast.LENGTH_SHORT).show()
                }
            }
        }

        @JavascriptInterface
        fun restoreDnd() {
            runOnUiThread { restoreDndInternal() }
        }

        @JavascriptInterface
        fun pinApp() {
            runOnUiThread {
                try {
                    startLockTask()
                    webView.postDelayed({
                        val am = getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
                        val isPinned = am != null && am.lockTaskModeState != ActivityManager.LOCK_TASK_MODE_NONE
                        if (!isPinned) {
                            Toast.makeText(
                                this@MainActivity,
                                "Turn on 'App Pinning' in Android Security Settings, then tap Pin App Now again",
                                Toast.LENGTH_LONG
                            ).show()
                        }
                        notifyFocusStatusChanged()
                    }, 900L)
                } catch (_: Exception) {
                    Toast.makeText(
                        this@MainActivity,
                        "App Pinning is disabled in Android Settings → Security",
                        Toast.LENGTH_LONG
                    ).show()
                    notifyFocusStatusChanged()
                }
            }
        }

        @JavascriptInterface
        fun openSecuritySettings() {
            runOnUiThread {
                try {
                    startActivity(Intent(Settings.ACTION_SECURITY_SETTINGS))
                } catch (_: Exception) {
                    try {
                        startActivity(Intent(Settings.ACTION_SETTINGS))
                    } catch (_: Exception) {}
                }
            }
        }

        @JavascriptInterface
        fun unpinApp() {
            runOnUiThread {
                try {
                    val am = getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
                    if (am != null && am.lockTaskModeState != ActivityManager.LOCK_TASK_MODE_NONE) {
                        stopLockTask()
                    }
                } catch (_: Exception) {}
                notifyFocusStatusChanged()
            }
        }

        @JavascriptInterface
        fun setLandscape(landscape: Boolean) {
            runOnUiThread {
                try {
                    requestedOrientation = if (landscape) {
                        ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
                    } else {
                        ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
                    }
                } catch (_: Exception) {}
            }
        }

        @JavascriptInterface
        fun setSprintLocked(locked: Boolean) {
            sprintLocked = locked
        }

        @JavascriptInterface
        @Suppress("DEPRECATION")
        fun vibrate(ms: Long) {
            try {
                val duration = ms.coerceIn(5L, 1000L)
                val vibrator: Vibrator? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    val vm = getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as? VibratorManager
                    vm?.defaultVibrator
                } else {
                    getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
                }
                if (vibrator != null && vibrator.hasVibrator()) {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                        vibrator.vibrate(VibrationEffect.createOneShot(duration, VibrationEffect.DEFAULT_AMPLITUDE))
                    } else {
                        vibrator.vibrate(duration)
                    }
                }
            } catch (_: Exception) {}
        }

        @JavascriptInterface
        fun hasNotificationPermission(): Boolean {
            return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                ContextCompat.checkSelfPermission(
                    this@MainActivity,
                    Manifest.permission.POST_NOTIFICATIONS
                ) == PackageManager.PERMISSION_GRANTED
            } else {
                NotificationManagerCompat.from(this@MainActivity).areNotificationsEnabled()
            }
        }

        @JavascriptInterface
        fun requestNotificationPermission() {
            runOnUiThread {
                try {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                        if (ContextCompat.checkSelfPermission(
                                this@MainActivity,
                                Manifest.permission.POST_NOTIFICATIONS
                            ) == PackageManager.PERMISSION_GRANTED
                        ) {
                            notifyNotificationPermissionChanged(true)
                        } else {
                            val askedBefore = prefs.getBoolean("notif_perm_asked_once", false)
                            val canPrompt = !askedBefore || ActivityCompat.shouldShowRequestPermissionRationale(
                                this@MainActivity,
                                Manifest.permission.POST_NOTIFICATIONS
                            )
                            if (canPrompt) {
                                prefs.edit().putBoolean("notif_perm_asked_once", true).apply()
                                ActivityCompat.requestPermissions(
                                    this@MainActivity,
                                    arrayOf(Manifest.permission.POST_NOTIFICATIONS),
                                    REQ_POST_NOTIFICATIONS
                                )
                            } else {
                                val intent = Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).apply {
                                    putExtra(Settings.EXTRA_APP_PACKAGE, packageName)
                                }
                                startActivity(intent)
                            }
                        }
                    } else {
                        val enabled = NotificationManagerCompat.from(this@MainActivity).areNotificationsEnabled()
                        if (!enabled) {
                            val intent = Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).apply {
                                putExtra(Settings.EXTRA_APP_PACKAGE, packageName)
                            }
                            startActivity(intent)
                        }
                        notifyNotificationPermissionChanged(enabled)
                    }
                } catch (_: Exception) {}
            }
        }

        @JavascriptInterface
        fun showLocalNotification(id: Int, title: String, body: String) {
            runOnUiThread {
                try {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
                        ContextCompat.checkSelfPermission(
                            this@MainActivity,
                            Manifest.permission.POST_NOTIFICATIONS
                        ) != PackageManager.PERMISSION_GRANTED
                    ) {
                        return@runOnUiThread
                    }
                    ensureNotificationChannel()
                    val openIntent = Intent(this@MainActivity, MainActivity::class.java).apply {
                        flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
                    }
                    val piFlags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
                    } else {
                        PendingIntent.FLAG_UPDATE_CURRENT
                    }
                    val pendingIntent = PendingIntent.getActivity(this@MainActivity, id, openIntent, piFlags)
                    val safeTitle = title.trim().ifEmpty { "Psycholexicon" }
                    val safeBody = body.trim()
                    val notif = NotificationCompat.Builder(this@MainActivity, NOTIF_CHANNEL_ID)
                        .setSmallIcon(R.mipmap.ic_launcher)
                        .setContentTitle(safeTitle)
                        .setContentText(safeBody)
                        .setStyle(NotificationCompat.BigTextStyle().bigText(safeBody))
                        .setPriority(NotificationCompat.PRIORITY_DEFAULT)
                        .setAutoCancel(true)
                        .setContentIntent(pendingIntent)
                        .build()
                    NotificationManagerCompat.from(this@MainActivity).notify(id, notif)
                } catch (_: Exception) {}
            }
        }
    }

    inner class SyncBridge {
        @JavascriptInterface
        fun openSyncPanel() {
            runOnUiThread { showSyncDialog() }
        }

        @JavascriptInterface
        fun checkOtaNow() {
            checkAndApplyGitHubOta(showToast = true)
        }

        @JavascriptInterface
        fun getServerUrlJson(): String = gson.toJson(mapOf("serverUrl" to getServerUrl()))

        @JavascriptInterface
        fun setServerUrl(url: String) {
            prefs.edit().putString("server_url", url.trim()).apply()
        }

        @JavascriptInterface
        fun getSyncStatusJson(): String {
            refreshSyncBridgeCache()
            return cachedSyncStatusJson
        }

        @JavascriptInterface
        fun getOfflineLessonsJson(): String {
            refreshSyncBridgeCache()
            return cachedOfflineLessonsJson
        }

        @JavascriptInterface
        fun getOfflineQuestionsJson(): String {
            refreshSyncBridgeCache()
            return cachedOfflineQuestionsJson
        }

        @JavascriptInterface
        fun syncNow() {
            val url = getServerUrl()
            if (url.startsWith("http://") || url.startsWith("https://")) {
                runSync(url, showToast = true)
            } else {
                checkAndApplyGitHubOta(showToast = true)
            }
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        ensureNotificationChannel()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            !prefs.getBoolean("asked_notif_perm_v1", false) &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            prefs.edit().putBoolean("asked_notif_perm_v1", true).apply()
            ActivityCompat.requestPermissions(this, arrayOf(Manifest.permission.POST_NOTIFICATIONS), REQ_POST_NOTIFICATIONS)
        }

        db = Room.databaseBuilder(
            applicationContext,
            SyncDatabase::class.java,
            "psycholexicon_sync.db"
        ).build()

        val root = FrameLayout(this).apply {
            setBackgroundColor(Color.parseColor("#F7F1E3"))
        }

        webView = WebView(this).apply {
            setBackgroundColor(Color.parseColor("#F7F1E3"))
            setLayerType(View.LAYER_TYPE_HARDWARE, null)
            fitsSystemWindows = true
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.KITKAT_WATCH) {
                setOnApplyWindowInsetsListener { v, insets ->
                    @Suppress("DEPRECATION")
                    v.setPadding(
                        insets.systemWindowInsetLeft,
                        insets.systemWindowInsetTop,
                        insets.systemWindowInsetRight,
                        insets.systemWindowInsetBottom
                    )
                    @Suppress("DEPRECATION")
                    insets.consumeSystemWindowInsets()
                }
            }
        }

        val settings = webView.settings
        settings.javaScriptEnabled = true
        settings.domStorageEnabled = true
        settings.allowFileAccess = true
        settings.databaseEnabled = true
        settings.mediaPlaybackRequiresUserGesture = false
        settings.useWideViewPort = true
        settings.loadWithOverviewMode = true

        webView.addJavascriptInterface(FocusBridge(), "AndroidFocusBridge")
        webView.addJavascriptInterface(SyncBridge(), "PsycholexiconSync")
        webView.webViewClient = WebViewClient()
        webView.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(
                view: WebView?,
                callback: ValueCallback<Array<Uri>>?,
                fileChooserParams: FileChooserParams?
            ): Boolean {
                filePathCallback?.onReceiveValue(null)
                filePathCallback = callback
                return try {
                    val pickIntent = Intent(Intent.ACTION_GET_CONTENT).apply {
                        addCategory(Intent.CATEGORY_OPENABLE)
                        type = "image/*"
                    }
                    fileChooserLauncher.launch(Intent.createChooser(pickIntent, "Select Profile Photo"))
                    true
                } catch (_: Exception) {
                    filePathCallback?.onReceiveValue(null)
                    filePathCallback = null
                    false
                }
            }
        }

        root.addView(
            webView,
            FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT
            )
        )

        setContentView(root)
        ensureOfflineLucideInOtaDir()

        val otaIndex = File(getOtaDir(), "index.html")
        val savedOtaVer = prefs.getString(KEY_OTA_VERSION, "") ?: ""
        if (otaIndex.exists() && isVersionOlder(savedOtaVer, BUNDLED_ASSET_VERSION)) {
            otaIndex.delete()
            prefs.edit().putString(KEY_OTA_VERSION, BUNDLED_ASSET_VERSION).apply()
        }
        if (otaIndex.exists() && otaIndex.length() > 50000L) {
            webView.loadUrl("file://${otaIndex.absolutePath}")
        } else {
            webView.loadUrl("file:///android_asset/index.html")
        }

        // Auto-check GitHub OTA from Psycholexicon-sync1/ota/ on startup
        checkAndApplyGitHubOta(showToast = false)

        // Also auto-sync with centralized Psycholexicon Sync backend if configured
        val savedUrl = getServerUrl()
        if (savedUrl.startsWith("http://") || savedUrl.startsWith("https://")) {
            runSync(savedUrl, showToast = false)
        }

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (sprintLocked) {
                    webView.evaluateJavascript("if(window.onNativeBackPressed)window.onNativeBackPressed();", null)
                    return
                }
                webView.evaluateJavascript(
                    "(function(){ if(window.onNativeBackPressed) return window.onNativeBackPressed(); return 'exit'; })()"
                ) { value ->
                    if ("\"handled\"" == value) return@evaluateJavascript
                    if (webView.canGoBack()) {
                        webView.goBack()
                    } else {
                        finish()
                    }
                }
            }
        })
    }

    private fun showSyncDialog() {
        val box = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(48, 36, 48, 24)
        }

        val infoText = TextView(this).apply {
            text = "Loading sync status..."
            textSize = 13f
            setPadding(0, 0, 0, 20)
        }

        val urlInput = EditText(this).apply {
            hint = "Optional Sync Server URL (https://...)"
            setText(getServerUrl())
            isSingleLine = true
        }

        box.addView(infoText)
        box.addView(urlInput)

        lifecycleScope.launch {
            val statusStr = withContext(Dispatchers.IO) {
                val state = db.syncDao().getState()
                val lessons = db.syncDao().getResourcesByType("lesson").size
                val questions = db.syncDao().getResourcesByType("question").size
                val timeStr = if (state != null && state.lastSyncedAt > 0L) {
                    SimpleDateFormat("yyyy-MM-dd HH:mm", Locale.getDefault()).format(Date(state.lastSyncedAt))
                } else {
                    "Never"
                }
                "GitHub OTA Version: ${getOtaVersion()}\n" +
                    "Sync Server Version: ${state?.activeVersion ?: "Not connected"}\n" +
                    "Last Server Sync: $timeStr\n" +
                    "Synced Lessons: $lessons  |  Questions: $questions"
            }
            infoText.text = statusStr
        }

        AlertDialog.Builder(this)
            .setTitle("Psycholexicon Sync & OTA")
            .setView(box)
            .setPositiveButton("Check OTA & Sync") { _, _ ->
                checkAndApplyGitHubOta(showToast = true)
                val url = urlInput.text.toString().trim()
                if (url.startsWith("http://") || url.startsWith("https://")) {
                    prefs.edit().putString("server_url", url).apply()
                    runSync(url, showToast = true)
                }
            }
            .setNeutralButton("Admin Web") { _, _ ->
                val url = urlInput.text.toString().trim()
                if (url.startsWith("http://") || url.startsWith("https://")) {
                    startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
                } else {
                    Toast.makeText(this, "Enter a Sync Server URL first", Toast.LENGTH_SHORT).show()
                }
            }
            .setNegativeButton("Close", null)
            .show()
    }

    private fun runSync(baseUrl: String, showToast: Boolean) {
        lifecycleScope.launch {
            val result = withContext(Dispatchers.IO) {
                try {
                    val normalizedUrl = if (baseUrl.endsWith("/")) baseUrl else "$baseUrl/"
                    val api = Retrofit.Builder()
                        .baseUrl(normalizedUrl)
                        .addConverterFactory(GsonConverterFactory.create())
                        .build()
                        .create(SyncApiService::class.java)

                    val stagingDir = File(filesDir, "psycholexicon_sync/staging")
                    val engine = SyncEngine(api, db.syncDao(), stagingDir, "1.0.0", getDeviceIdSafe())
                    val res = engine.syncNow()
                    PsycholexiconSyncWorker.schedulePeriodic(applicationContext, normalizedUrl, "1.0.0")
                    res
                } catch (e: Exception) {
                    SyncResult.Failure(e.message ?: "Network error")
                }
            }

            if (showToast) {
                val msg = when (result) {
                    is SyncResult.UpToDate -> "Server up to date (${result.version ?: "none"})"
                    is SyncResult.Updated -> "Server synced v${result.version} (${result.updatedCount} items)"
                    is SyncResult.Incompatible -> "App update required (>= ${result.minAppVersion})"
                    is SyncResult.Failure -> "Server sync failed: ${result.reason}"
                }
                Toast.makeText(this@MainActivity, msg, Toast.LENGTH_LONG).show()
            }
        }
    }

    override fun onKeyDown(keyCode: Int, event: KeyEvent?): Boolean {
        if (keyCode == KeyEvent.KEYCODE_VOLUME_UP) {
            val now = System.currentTimeMillis()
            if (now - lastSecretTapMs > 2000L) {
                secretTapCount = 1
            } else {
                secretTapCount++
            }
            lastSecretTapMs = now
            if (secretTapCount >= 5) {
                secretTapCount = 0
                showSyncDialog()
                return true
            }
        }
        return super.onKeyDown(keyCode, event)
    }

    private fun ensureNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            try {
                val nm = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
                val channel = NotificationChannel(
                    NOTIF_CHANNEL_ID,
                    "Psycholexicon Notifications",
                    NotificationManager.IMPORTANCE_DEFAULT
                ).apply {
                    description = "Community replies, follows, direct messages, and curriculum announcements"
                }
                nm.createNotificationChannel(channel)
            } catch (_: Exception) {}
        }
    }

    private fun notifyNotificationPermissionChanged(granted: Boolean) {
        if (::webView.isInitialized) {
            webView.post {
                webView.evaluateJavascript(
                    "if(window.onNotificationPermissionChanged)window.onNotificationPermissionChanged($granted);",
                    null
                )
            }
        }
    }

    override fun onRequestPermissionsResult(
        requestCode: Int,
        permissions: Array<out String>,
        grantResults: IntArray
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == REQ_POST_NOTIFICATIONS) {
            val granted = grantResults.isNotEmpty() && grantResults[0] == PackageManager.PERMISSION_GRANTED
            notifyNotificationPermissionChanged(granted)
        }
    }

    private fun notifyFocusStatusChanged() {
        if (::webView.isInitialized) {
            webView.post {
                webView.evaluateJavascript(
                    "if(window.refreshNativeFocusStatus)window.refreshNativeFocusStatus();",
                    null
                )
            }
        }
    }

    private fun restoreDndInternal() {
        if (!dndModifiedByApp) return
        try {
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
            if (nm != null && nm.isNotificationPolicyAccessGranted) {
                val target = previousInterruptionFilter ?: NotificationManager.INTERRUPTION_FILTER_ALL
                nm.setInterruptionFilter(target)
            }
        } catch (_: Exception) {}
        dndModifiedByApp = false
        previousInterruptionFilter = null
    }

    private var hasCompletedInitialResume = false

    override fun onResume() {
        super.onResume()
        if (hasCompletedInitialResume) {
            notifyFocusStatusChanged()
        } else {
            hasCompletedInitialResume = true
        }
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
    }

    override fun onDestroy() {
        restoreDndInternal()
        try {
            val am = getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
            if (am != null && am.lockTaskModeState != ActivityManager.LOCK_TASK_MODE_NONE) {
                stopLockTask()
            }
        } catch (_: Exception) {}
        super.onDestroy()
    }
}
