package io.github.nimbleflux.wayli.assistant

import io.github.nimbleflux.fluxbase.FluxbaseClient
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull

/** The app setting that turns the Wayli Assistant on, per instance. */
internal const val AI_ENABLED_SETTING_KEY = "app.ai.enabled"

/**
 * One `app.settings` row as returned by the batch endpoint. Only the fields
 * this client reads are modelled; the platform's JSON decoder ignores the
 * rest (id, value_type, audit fields, …).
 */
@Serializable
data class AssistantSetting(val key: String? = null, val value: JsonElement? = null)

/**
 * Reads whether the instance has AI enabled, for the assistant gate.
 *
 * Uses the platform's batch settings endpoint (`POST /api/v1/settings/batch`),
 * which — despite living behind the admin SDK on web — is readable by any
 * authenticated user: RLS exposes non-secret settings to the tenant. A
 * missing key, an unreadable value, or any error resolves to `false`, so the
 * assistant stays hidden rather than offering a chat that cannot answer.
 *
 * The provider check web pairs with this (admin-only `listProviders`) is
 * deliberately not mirrored: a misconfigured provider surfaces at chat time
 * as a PROVIDER_ERROR instead of hiding the button.
 *
 * The outcome is cached in memory for the session; failures are not cached,
 * so a transient error recovers on the next sign-in.
 */
@Singleton
class AssistantEnablementRepository @Inject constructor(
    private val client: FluxbaseClient,
) {

    @Volatile
    private var cached: Boolean? = null

    suspend fun isAiEnabled(): Boolean {
        cached?.let { return it }
        val result = runCatching {
            val settings: List<AssistantSetting> = client.http.post(
                "/api/v1/settings/batch",
                mapOf("keys" to listOf(AI_ENABLED_SETTING_KEY)),
            )
            parseAiEnabled(settings)
        }
        if (result.isSuccess) cached = result.getOrThrow()
        return result.getOrDefault(false)
    }
}

/**
 * Interprets a batch-settings response: the `app.ai.enabled` row's value is
 * a JSON boolean; a stringly-typed "true" is accepted too. Anything else —
 * absent key, null value, unexpected shape — means disabled.
 */
internal fun parseAiEnabled(settings: List<AssistantSetting>): Boolean {
    val setting = settings.firstOrNull { it.key == AI_ENABLED_SETTING_KEY } ?: return false
    val value = setting.value ?: return false
    if (value !is JsonPrimitive) return false
    return value.booleanOrNull ?: value.contentOrNull.equals("true", ignoreCase = true)
}