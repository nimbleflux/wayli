package io.github.nimbleflux.wayli.assistant

import kotlin.test.Test
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import kotlinx.serialization.decodeFromString
import kotlinx.serialization.json.Json

/**
 * Tests for the enablement interpretation. The HTTP call itself is a thin
 * `runCatching` around the platform's batch settings endpoint (the SDK's
 * reified `post` cannot be mocked), so the observable behaviour under test
 * here is: what wire shapes mean "enabled" and what mean "disabled".
 */
class AssistantEnablementRepositoryTest {

    private val sdkJson = Json { ignoreUnknownKeys = true }

    private fun row(key: String?, valueRaw: String?): AssistantSetting = AssistantSetting(
        key = key,
        value = valueRaw?.let { sdkJson.parseToJsonElement(it) },
    )

    @Test
    fun `boolean true enables`() {
        assertTrue(parseAiEnabled(listOf(row(AI_ENABLED_SETTING_KEY, "true"))))
    }

    @Test
    fun `boolean false disables`() {
        assertFalse(parseAiEnabled(listOf(row(AI_ENABLED_SETTING_KEY, "false"))))
    }

    @Test
    fun `stringly typed true enables`() {
        assertTrue(parseAiEnabled(listOf(row(AI_ENABLED_SETTING_KEY, "\"true\""))))
        assertTrue(parseAiEnabled(listOf(row(AI_ENABLED_SETTING_KEY, "\"TRUE\""))))
    }

    @Test
    fun `missing key disables`() {
        // The batch endpoint returns an empty list when the key was never set.
        assertFalse(parseAiEnabled(emptyList()))
        assertFalse(parseAiEnabled(listOf(row("app.something.else", "true"))))
    }

    @Test
    fun `null or absent value disables`() {
        assertFalse(parseAiEnabled(listOf(row(AI_ENABLED_SETTING_KEY, null))))
    }

    @Test
    fun `unexpected value shapes disable conservatively`() {
        assertFalse(parseAiEnabled(listOf(row(AI_ENABLED_SETTING_KEY, "{\"enabled\":true}"))))
        assertFalse(parseAiEnabled(listOf(row(AI_ENABLED_SETTING_KEY, "[true]"))))
        assertFalse(parseAiEnabled(listOf(row(AI_ENABLED_SETTING_KEY, "\"yes\""))))
        assertFalse(parseAiEnabled(listOf(row(AI_ENABLED_SETTING_KEY, "1"))))
    }

    @Test
    fun `decodes batch rows carrying extra platform fields`() {
        // Real rows carry id, value_type, editable_by, audit timestamps, …
        val rows = sdkJson.decodeFromString<List<AssistantSetting>>(
            """[
                {"id":"other","key":"app.other.setting","value":false,"value_type":"boolean"},
                {"id":"x","key":"app.ai.enabled","value":true,"value_type":"boolean","editable_by":["admin"],"created_at":"2026-12-11T00:00:00Z","updated_at":"2026-12-11T00:00:00Z"}
            ]""",
        )
        assertTrue(parseAiEnabled(rows))
    }

    @Test
    fun `row without key is ignored not crashing`() {
        val rows = sdkJson.decodeFromString<List<AssistantSetting>>(
            """[{"value":true},{"key":"app.ai.enabled","value":false}]""",
        )
        assertFalse(parseAiEnabled(rows))
    }
}