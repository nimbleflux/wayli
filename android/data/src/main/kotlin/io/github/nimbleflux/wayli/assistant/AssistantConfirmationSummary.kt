package io.github.nimbleflux.wayli.assistant

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull

/**
 * What an approval card shows about a call the assistant wants to run.
 *
 * A confirmation_required event (Fluxbase >= 2026.12.4, chatbot
 * confirm-actions) names the tool and carries the arguments the model wrote.
 * "invoke_rpc" on its own says nothing a user can approve, so this turns the
 * known Wayli write calls into a headline plus one line per concrete change —
 * for a plan proposal, the items about to be saved. Mirrors the web client's
 * assistant-confirmation.ts.
 *
 * Everything here parses model-produced JSON: it never throws, and anything
 * it does not recognise degrades to the raw arguments rather than to an
 * empty card. Lines are plain text because this screen uses literal strings.
 */
object AssistantConfirmationSummary {

    private val json = Json { ignoreUnknownKeys = true }
    private const val SHORT_ID_LENGTH = 8

    /** The one-line description of the proposed call. */
    fun headline(toolName: String?, toolArgsRaw: String?): String {
        val args = parseObject(toolArgsRaw) ?: return genericHeadline(toolName)
        val procedure = procedureOf(toolName, args)
        val params = args.obj("params") ?: JsonObject(emptyMap())
        return when (procedure) {
            "apply-trip-plan-changes" -> {
                // No count in the headline: the lines below show the changes.
                if (parseChanges(params["changes"]).isEmpty()) "Run apply-trip-plan-changes"
                else "Update your trip plan"
            }
            "create-trip" -> {
                val start = params.str("start_date") ?: "…"
                "Create trip “${params.str("title") ?: "…"}” · $start – ${params.str("end_date") ?: start}"
            }
            "update-trip" -> "Update trip #${shortId(params.str("id"))}"
            "approve-detected-trip" -> "Approve suggested trip #${shortId(params.str("id"))}"
            "reject-detected-trip" -> "Reject suggested trip #${shortId(params.str("id"))}"
            "add-want-to-visit" -> "Add “${params.str("title") ?: "…"}” to your wishlist"
            "delete-want-to-visit" -> "Remove #${shortId(params.str("id"))} from your wishlist"
            else -> "Run ${procedure ?: toolName ?: "the proposed action"}"
        }
    }

    /** One line per concrete change; empty for single-object calls. */
    fun lines(toolName: String?, toolArgsRaw: String?): List<String> {
        val args = parseObject(toolArgsRaw) ?: return emptyList()
        val procedure = procedureOf(toolName, args)
        val params = args.obj("params") ?: JsonObject(emptyMap())
        return when (procedure) {
            "apply-trip-plan-changes" -> {
                val changes = parseChanges(params["changes"])
                if (changes.isEmpty()) listOf(params.toString().take(200)) else changes.map(::changeLine)
            }
            // Which fields the call sets is the whole content of this change.
            "update-trip" -> params.filterKeys { it != "id" }
                .mapNotNull { (field, value) ->
                    (value as? JsonPrimitive)?.contentOrNull?.let { "Set · $field = $it" }
                }
            else -> emptyList()
        }
    }

    //region internals

    private fun genericHeadline(toolName: String?): String =
        "Assistant wants to run ${toolName ?: "an action"}"

    /** invoke_rpc is { name, namespace?, params }; the procedure name is what the user is asked about. */
    private fun procedureOf(toolName: String?, args: JsonObject): String? =
        if (toolName == "invoke_rpc") args.str("name") ?: "" else null

    private fun changeLine(change: JsonObject): String {
        val parts = mutableListOf<String>()
        when (change.str("op")) {
            "update", "delete" -> {
                parts += if (change.str("op") == "update") "Change" else "Remove"
                if (change.str("op") == "update") change.str("start_time")?.let(parts::add)
                // The change names the item it edits; a title, when present, says more than its id.
                val subject = change.str("title") ?: "#${shortId(change.str("item_id"))}"
                parts += subject
            }
            else -> {
                parts += "Add"
                change.int("day_number")?.let { parts += "Day $it" }
                change.str("start_time")?.let(parts::add)
                change.str("title")?.let(parts::add)
                change.str("type")?.let { parts += "($it)" }
            }
        }
        return parts.joinToString(" · ")
    }

    /** The RPC's `changes` arrives as the model wrote it: a JSON-array string, or already an array. */
    private fun parseChanges(value: JsonElement?): List<JsonObject> {
        val element = when (value) {
            is JsonPrimitive -> if (value.isString) {
                runCatching { json.parseToJsonElement(value.content) }.getOrNull() ?: return emptyList()
            } else return emptyList()
            else -> value
        } ?: return emptyList()
        return (element as? JsonArray)?.mapNotNull { it as? JsonObject } ?: emptyList()
    }

    private fun parseObject(raw: String?): JsonObject? {
        if (raw.isNullOrBlank()) return null
        return runCatching { json.parseToJsonElement(raw) as? JsonObject }.getOrNull()
    }

    private fun shortId(id: String?): String =
        id?.let { if (it.length > SHORT_ID_LENGTH) it.take(SHORT_ID_LENGTH) else it } ?: ""

    private fun JsonObject.obj(key: String): JsonObject? = this[key] as? JsonObject

    private fun JsonObject.str(key: String): String? =
        (this[key] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull?.trim()?.ifEmpty { null }

    private fun JsonObject.int(key: String): Int? =
        (this[key] as? JsonPrimitive)?.contentOrNull?.trim()?.toIntOrNull()

    //endregion
}
