package com.psycholexicon.sync.app

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class NetworkPolicyTest {
    private val base = "https://psycholexicon-sync-api.onrender.com"
    private val raw = "https://raw.githubusercontent.com/Rains746/Psycholexicon-sync1/main/ota/remote_content.json"
    @Test fun learnerAndCommunityRequests() {
        assertTrue(NetworkPolicy.permits("$base/api/v1/learner/login", "POST", "", "{}"))
        assertTrue(NetworkPolicy.permits("$base/api/v1/learner/register", "POST", "", "{}"))
        assertTrue(NetworkPolicy.permits("$base/api/v1/learner/learning/state", "GET", "Bearer a.b.c", ""))
        assertTrue(NetworkPolicy.permits("$base/api/v1/community/posts?limit=20", "GET", "", ""))
    }
    @Test fun blocksUntrustedDestinationsAndTraversal() {
        for (url in listOf("http://psycholexicon-sync-api.onrender.com/api/v1/learner/login",
            "$base.evil.test/api/v1/learner/login", "$base:444/api/v1/learner/login",
            "https://user@psycholexicon-sync-api.onrender.com/api/v1/learner/login",
            "$base/api/v1/learner/../admin/learners", "$base/api/v1/learner/%2e%2e/admin",
            "$base/api/v1/admin/learners", "file:///data/data/secret")) {
            assertFalse(url, NetworkPolicy.permits(url, "GET", "", ""))
        }
    }
    @Test fun otaIsReadOnlyAndNeverReceivesBearerToken() {
        assertTrue(NetworkPolicy.permits("$raw?t=123", "GET", "", ""))
        assertFalse(NetworkPolicy.permits(raw, "POST", "", "{}"))
        assertFalse(NetworkPolicy.permits(raw, "GET", "Bearer test", ""))
        assertFalse(NetworkPolicy.permits("$raw/../index.html", "GET", "", ""))
        assertFalse(NetworkPolicy.permits("$base/api/v1/learner/me", "GET", "Bearer token\r\n", ""))
    }
}
