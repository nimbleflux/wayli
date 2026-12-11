package io.github.nimbleflux.wayli.assistant

import io.github.nimbleflux.fluxbase.FluxbaseError
import io.github.nimbleflux.fluxbase.core.FluxbaseException
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull

/** The app setting that turns the Wayli Assistant on, per instance. */
internal const val AI_ENABLED_SETTING_KEY = "app.ai.enabled"

/**
 * Auth-required read of [AI_ENABLED_SETTING_KEY]: any signed-in user may read
 * a non-secret system setting; the server answers 404 when the key is not set.
 */
internal const val AI_ENABLED_SETTING_PATH = "/api/v1/settings/user/system/$AI_ENABLED_SETTING_KEY"

/**
 * One system setting as returned by [AI_ENABLED_SETTING_PATH]. The platform
 * answers with the stored JSONB, which carries the setting under its own
 * `value` key: `{"key":"app.ai.enabled","value":{"value":true}}`.
 */
@Serializable
data class AssistantSystemSetting(val key: String? = null, val value: JsonElement? = null)

/**
 * Reads whether the instance has AI enabled, for the assistant gate.
 *
 * The read goes through an auth-REQUIRED route on purpose. The batch settings
 * route accepts anonymous callers, so a request made with an expired access
 * token — every cold start after the token's hour — was answered as a
 * stranger: `200 []`, which the gate took for "disabled" and cached for the
 * life of the process. A required-auth route answers such a request with 401,
 * which the SDK turns into one token refresh and retry.
 *
 * [isAiEnabled] returns `null` when the answer is not known — no session, or
 * a read the server did not settle (offline, a refresh that did not recover).
 * Callers keep their previous state then; the next sign-in or token refresh
 * asks again. Only a settled answer is cached, per user. A missing key (404)
 * is settled: it means disabled.
 *
 * The provider check web pairs with this (admin-only `listProviders`) is
 * deliberately not mirrored: a misconfigured provider surfaces at chat time
 * as a PROVIDER_ERROR instead of hiding the button.
 */
class AssistantEnablementRepository(
    private val currentUserId: suspend () -> String?,
    private val readSetting: suspend () -> Result<AssistantSystemSetting>,
) {

    /** A settled answer, and the user it was read for. */
    private class Answer(val userId: String, val enabled: Boolean)

    @Volatile
    private var cached: Answer? = null

    suspend fun isAiEnabled(): Boolean? {
        val userId = currentUserId() ?: return null
        cached?.takeIf { it.userId == userId }?.let { return it.enabled }
        val result = readSetting()
        val enabled = when {
            result.isSuccess -> parseAiEnabled(result.getOrThrow())
            isNotFound(result.exceptionOrNull()) -> false
            else -> return null
        }
        cached = Answer(userId, enabled)
        return enabled
    }
}

/** A 404 from the platform, in either shape its errors reach the app. */
private fun isNotFound(error: Throwable?): Boolean {
    val status = (error as? FluxbaseException)?.status ?: (error as? FluxbaseError)?.status
    return status == 404
}

/**
 * Interprets the setting: its value is a JSON boolean; a stringly-typed
 * "true" is accepted too. Anything else — null value, unexpected shape —
 * means disabled.
 */
internal fun parseAiEnabled(setting: AssistantSystemSetting): Boolean {
    val stored = setting.value ?: return false
    val value = (stored as? JsonObject)?.get("value") ?: stored
    if (value !is JsonPrimitive) return false
    return value.booleanOrNull ?: value.contentOrNull.equals("true", ignoreCase = true)
}
