package io.github.nimbleflux.wayli.assistant

import io.github.nimbleflux.fluxbase.FluxbaseError
import io.github.nimbleflux.fluxbase.core.FluxbaseException
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.serialization.json.Json

private val sdkJson = Json { ignoreUnknownKeys = true }

/** The system-setting body as the SDK decodes it: `value` is the stored JSONB. */
private fun setting(valueRaw: String?): AssistantSystemSetting = AssistantSystemSetting(
    key = AI_ENABLED_SETTING_KEY,
    value = valueRaw?.let { sdkJson.parseToJsonElement(it) },
)

/**
 * Tests for the enablement gate: how the wire shapes are interpreted, and the
 * rules around the read — never asking anonymously, caching only a settled
 * answer, and only for the user it was read for. The HTTP call itself is
 * wired in RepositoryModule (the SDK's reified `get` cannot be mocked).
 */
class AssistantEnablementRepositoryTest {

    private fun decode(body: String): AssistantSystemSetting = sdkJson.decodeFromString(body)

    // ---- wire shapes ----

    @Test
    fun `stored object carrying a boolean is the answer`() {
        assertTrue(parseAiEnabled(setting("""{"value":true}""")))
        assertFalse(parseAiEnabled(setting("""{"value":false}""")))
    }

    @Test
    fun `a bare boolean is accepted too`() {
        assertTrue(parseAiEnabled(setting("true")))
    }

    @Test
    fun `stringly typed true enables`() {
        assertTrue(parseAiEnabled(setting("""{"value":"true"}""")))
        assertTrue(parseAiEnabled(setting("""{"value":"TRUE"}""")))
    }

    @Test
    fun `null or absent value disables`() {
        assertFalse(parseAiEnabled(setting(null)))
        assertFalse(parseAiEnabled(setting("""{"description":"no value here"}""")))
    }

    @Test
    fun `unexpected value shapes disable conservatively`() {
        assertFalse(parseAiEnabled(setting("""{"value":{"enabled":true}}""")))
        assertFalse(parseAiEnabled(setting("""{"value":[true]}""")))
        assertFalse(parseAiEnabled(setting("""{"value":"yes"}""")))
        assertFalse(parseAiEnabled(setting("""{"value":1}""")))
    }

    @Test
    fun `the system-setting response decodes`() {
        assertTrue(parseAiEnabled(decode("""{"key":"app.ai.enabled","value":{"value":true}}""")))
    }

    // ---- the read ----

    /** A repository for [userId] (null = signed out) whose reads answer [answer]. */
    private class Harness(userId: String?) {
        var userId = userId
        var reads = 0
        var answer: Result<AssistantSystemSetting> = Result.success(setting("""{"value":true}"""))
        val repo = AssistantEnablementRepository(
            currentUserId = { this.userId },
            readSetting = { reads++; answer },
        )

        /** The gate's answer; an unsettled read fails the test instead of passing silently. */
        suspend fun enabled(): Boolean = repo.isAiEnabled() ?: error("expected a settled answer")
    }

    @Test
    fun `a signed-out caller is not answered at all`() = runTest {
        val h = Harness(userId = null)
        assertNull(h.repo.isAiEnabled())
        assertEquals(0, h.reads)
    }

    @Test
    fun `a settled answer is read once and kept for that user only`() = runTest {
        val h = Harness(userId = "u1")
        assertTrue(h.enabled())
        assertTrue(h.enabled())
        assertEquals(1, h.reads)

        // Another account must not inherit u1's answer.
        h.userId = "u2"
        h.answer = Result.success(setting("""{"value":false}"""))
        assertFalse(h.enabled())
        assertEquals(2, h.reads)
    }

    @Test
    fun `an unsettled read is not cached`() = runTest {
        val h = Harness(userId = "u1")
        h.answer = Result.failure(FluxbaseException(status = 401, message = "Unauthorized"))
        assertNull(h.repo.isAiEnabled())

        h.answer = Result.success(setting("""{"value":true}"""))
        assertTrue(h.enabled())
        assertEquals(2, h.reads)
    }

    @Test
    fun `server and transport failures are unsettled alike`() = runTest {
        val h = Harness(userId = "u1")
        for (failure in listOf(
            FluxbaseException(status = 503, message = "Service Unavailable"),
            FluxbaseException(status = 408, message = "Request timeout"),
            java.io.IOException("offline"),
        )) {
            h.answer = Result.failure(failure)
            assertNull(h.repo.isAiEnabled(), failure.toString())
        }
        assertEquals(3, h.reads)
    }

    @Test
    fun `a missing key is a settled disabled`() = runTest {
        val h = Harness(userId = "u1")
        h.answer = Result.failure(FluxbaseException(status = 404, message = "Setting not found"))
        assertFalse(h.enabled())
        assertFalse(h.enabled())
        assertEquals(1, h.reads)
    }

    @Test
    fun `not-found is recognised in the response-wrapped error shape too`() = runTest {
        val h = Harness(userId = "u1")
        h.answer = Result.failure(FluxbaseError(status = 404, message = "Setting not found"))
        assertFalse(h.enabled())
        assertEquals(1, h.reads)
    }

    @Test
    fun `signing out drops the caller, not just the answer`() = runTest {
        val h = Harness(userId = "u1")
        assertTrue(h.enabled())
        h.userId = null
        assertNull(h.repo.isAiEnabled())
        assertEquals(1, h.reads)
    }
}
