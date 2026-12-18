package com.psycholexicon.sync.app

import java.net.URI

/** Explicit destinations of the bundled learner interface, not a general HTTP bridge. */
internal object NetworkPolicy {
    private const val API_HOST = "psycholexicon-sync-api.onrender.com"
    private const val RAW_HOST = "raw.githubusercontent.com"
    private const val RAW_PATH = "/Rains746/Psycholexicon-sync1/main/ota/remote_content.json"
    private val apiPath = Regex("/api/v1/(learner|community)(/[A-Za-z0-9_-]+)+")
    private val bearer = Regex("Bearer [A-Za-z0-9._~-]{1,8192}")

    fun permits(url: String, method: String, authorization: String, body: String): Boolean {
        if (url.length > 8192 || body.length > 5 * 1024 * 1024) return false
        if (method !in setOf("GET", "POST") || (method == "GET" && body.isNotEmpty())) return false
        if (authorization.isNotEmpty() && !bearer.matches(authorization)) return false
        val uri = try { URI(url) } catch (_: Exception) { return false }
        if (uri.scheme != "https" || uri.rawUserInfo != null || uri.port != -1 || uri.rawFragment != null) return false
        val path = uri.rawPath ?: return false
        return when (uri.host) {
            API_HOST -> apiPath.matches(path)
            RAW_HOST -> method == "GET" && authorization.isEmpty() && path == RAW_PATH &&
                (uri.rawQuery == null || Regex("t=[0-9]{1,20}").matches(uri.rawQuery))
            else -> false
        }
    }
}
