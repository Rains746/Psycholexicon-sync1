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
import android.webkit.WebResourceRequest
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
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
import okhttp3.Call
import okhttp3.Callback
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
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
        private const val BUNDLED_ASSET_VERSION = "2026.12.19.3"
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

    // Executable OTA is disabled until updates have a verified signature.
    private fun checkAndApplyGitHubOta(showToast: Boolean) {
        if (showToast) runOnUiThread {
            Toast.makeText(this, "App updates require a signed APK. Content sync remains available.", Toast.LENGTH_LONG).show()
        }
    }

    private fun sessionKey(): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        val alias = "psycholexicon_session_v1"
        (store.getKey(alias, null) as? SecretKey)?.let { return it }
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").apply {
            init(KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build())
        }.generateKey()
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

    private val httpsCalls = ConcurrentHashMap<String, Call>()
    private val httpsClient = OkHttpClient.Builder()
        .followRedirects(false)
        .followSslRedirects(false)
        .retryOnConnectionFailure(false)
        .connectTimeout(12, TimeUnit.SECONDS)
        .readTimeout(25, TimeUnit.SECONDS)
        .callTimeout(30, TimeUnit.SECONDS)
        .build()

    private fun networkResult(id: String, status: Int? = null, body: String = "", error: String? = null) {
        val result = JSONObject()
        if (error != null) result.put("error", error)
        else result.put("status", status).put("body", body)
        val script = "window.__plNetworkResult && window.__plNetworkResult(" +
            JSONObject.quote(id) + ", JSON.parse(" +
            JSONObject.quote(result.toString()) + "));"
        runOnUiThread {
            if (!isDestroyed && ::webView.isInitialized) webView.evaluateJavascript(script, null)
        }
    }

    inner class SyncBridge {
        @JavascriptInterface
        fun requestHttps(id: String, url: String, method: String, authorization: String, body: String) {
            if (!id.matches(Regex("pl_[0-9]{1,20}_[0-9]{1,12}"))) return
            if (!NetworkPolicy.permits(url, method, authorization, body) ||
                body.toByteArray(StandardCharsets.UTF_8).size > 5 * 1024 * 1024) {
                networkResult(id, error = "Unsupported network request.")
                return
            }
            if (httpsCalls.size >= 8) {
                networkResult(id, error = "Too many active requests. Please try again.")
                return
            }
            try {
                val builder = Request.Builder().url(url).header("Accept", "application/json")
                if (authorization.isNotEmpty()) builder.header("Authorization", authorization)
                if (method == "POST") builder.post(body.toRequestBody("application/json; charset=utf-8".toMediaType()))
                else builder.get()
                val call = httpsClient.newCall(builder.build())
                if (httpsCalls.putIfAbsent(id, call) != null) return
                call.enqueue(object : Callback {
                    override fun onFailure(call: Call, e: IOException) {
                        if (httpsCalls.remove(id, call)) networkResult(id, error =
                            "Cannot reach Psycholexicon. Check your internet connection and try again.")
                    }
                    override fun onResponse(call: Call, response: Response) {
                        try {
                            response.use {
                                if (response.code in 300..399) {
                                    if (httpsCalls.remove(id, call)) networkResult(id, error = "Unexpected server redirect.")
                                    return
                                }
                                val bytes = ByteArrayOutputStream()
                                response.body?.byteStream()?.use { stream ->
                                    val buffer = ByteArray(8192)
                                    while (true) {
                                        val count = stream.read(buffer)
                                        if (count == -1) break
                                        if (bytes.size() + count > 10 * 1024 * 1024) throw IOException("Response too large")
                                        bytes.write(buffer, 0, count)
                                    }
                                }
                                if (httpsCalls.remove(id, call)) networkResult(id, response.code,
                                    bytes.toString("UTF-8"))
                            }
                        } catch (_: Exception) {
                            if (httpsCalls.remove(id, call)) networkResult(id, error = "Could not read server response. Please try again.")
                        }
                    }
                })
            } catch (_: Exception) {
                httpsCalls.remove(id)?.cancel()
                networkResult(id, error = "Could not start secure network request.")
            }
        }

        @JavascriptInterface
        fun cancelHttps(id: String) {
            httpsCalls.remove(id)?.cancel()
        }

        @JavascriptInterface
        @Synchronized
        fun writeSecureSession(raw: String): Boolean = try {
            if (raw.length > 32768) false else {
                val cipher = Cipher.getInstance("AES/GCM/NoPadding")
                cipher.init(Cipher.ENCRYPT_MODE, sessionKey())
                val encrypted = cipher.doFinal(raw.toByteArray(StandardCharsets.UTF_8))
                prefs.edit().putString("secure_session_iv", Base64.encodeToString(cipher.iv, Base64.NO_WRAP))
                    .putString("secure_session_cipher", Base64.encodeToString(encrypted, Base64.NO_WRAP)).commit()
            }
        } catch (_: Exception) { false }

        @JavascriptInterface
        @Synchronized
        fun readSecureSession(): String = try {
            val iv = prefs.getString("secure_session_iv", null)
            val encrypted = prefs.getString("secure_session_cipher", null)
            if (iv == null || encrypted == null) "" else {
                val cipher = Cipher.getInstance("AES/GCM/NoPadding")
                cipher.init(Cipher.DECRYPT_MODE, sessionKey(), GCMParameterSpec(128, Base64.decode(iv, Base64.NO_WRAP)))
                String(cipher.doFinal(Base64.decode(encrypted, Base64.NO_WRAP)), StandardCharsets.UTF_8)
            }
        } catch (_: Exception) { "" }

        @JavascriptInterface
        @Synchronized
        fun clearSecureSession() {
            prefs.edit().remove("secure_session_iv").remove("secure_session_cipher").commit()
        }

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
            if (url.trim().startsWith("https://")) prefs.edit().putString("server_url", url.trim()).apply()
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
        // Local legacy OTA path is used only after replacing it with signed APK assets.
        settings.allowFileAccess = true
        @Suppress("DEPRECATION")
        settings.allowFileAccessFromFileURLs = false
        @Suppress("DEPRECATION")
        settings.allowUniversalAccessFromFileURLs = false
        settings.mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
        settings.databaseEnabled = true
        settings.mediaPlaybackRequiresUserGesture = false
        settings.useWideViewPort = true
        settings.loadWithOverviewMode = true

        webView.addJavascriptInterface(FocusBridge(), "AndroidFocusBridge")
        webView.addJavascriptInterface(SyncBridge(), "PsycholexiconSync")
        webView.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                // Never navigate a privileged WebView to an external page or frame.
                if (request.isForMainFrame && request.url.scheme == "https") {
                    try { startActivity(Intent(Intent.ACTION_VIEW, request.url)) } catch (_: Exception) {}
                }
                return true
            }
        }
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
        // Preserve the existing file URL for users previously using OTA (WebView storage migration).
        // Never execute downloaded HTML or JS, including an old cached version.
        val trustedLegacyPath = otaIndex.exists() && try {
            for (name in listOf("index.html", "lucide.min.js", "curriculum-bundle.js", "cbt-quest-data.js")) {
                val target = File(getOtaDir(), name)
                val temporary = File(getOtaDir(), "$name.signed.tmp")
                assets.open(name).use { input -> temporary.outputStream().use { input.copyTo(it) } }
                check(temporary.renameTo(target))
            }
            true
        } catch (_: Exception) { false }
        prefs.edit().putString(KEY_OTA_VERSION, BUNDLED_ASSET_VERSION).apply()
        webView.loadUrl(if (trustedLegacyPath) "file://${otaIndex.absolutePath}" else "file:///android_asset/index.html")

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
                    val engine = SyncEngine(api, db.syncDao(), stagingDir, "1.0.3", getDeviceIdSafe())
                    val res = engine.syncNow()
                    PsycholexiconSyncWorker.schedulePeriodic(applicationContext, normalizedUrl, "1.0.3")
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
        httpsCalls.values.forEach { it.cancel() }
        httpsCalls.clear()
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
