package io.github.nimbleflux.wayli.feature.assistant

/**
 * Typed in-app links in assistant answers, rewritten for rendering.
 *
 * The Wayli Assistant embeds structured references in its answers:
 * `[trip:<id>|label]`, `[place:<lat>,<lng>|label]`, `[trip-plan:<id>|label]`.
 * [rewriteTypedLinks] turns each well-formed reference into a markdown link
 * with the `wayli://` scheme, so [io.github.nimbleflux.wayli.designsystem.MarkdownText]
 * renders it as a tappable span and the assistant screen intercepts the scheme
 * for navigation (trip → trip detail, place → map centred on the coordinate,
 * trip-plan → trip detail; Android has no plan screen).
 *
 * Tolerance mirrors the web parser (`extractNavLinks` in ai-suggestions.ts):
 * the kind is case-insensitive, ref and label are trimmed, and anything
 * malformed is left exactly as written. Fenced code blocks are never
 * rewritten — a link-looking snippet inside code must stay code.
 */
internal fun rewriteTypedLinks(text: String): String {
    if (!text.contains('[')) return text
    val lines = text.split("\n")
    var inFence = false
    val out = StringBuilder()
    lines.forEachIndexed { index, line ->
        if (line.trimStart().startsWith("```")) inFence = !inFence
        if (index > 0) out.append('\n')
        out.append(if (inFence) line else line.rewriteTypedLinksLine())
    }
    return out.toString()
}

private val typedLinkRegex =
    Regex("""\[(trip|place|trip-plan):([^\]|]+)\|([^\]]+)\]""", RegexOption.IGNORE_CASE)

private fun String.rewriteTypedLinksLine(): String =
    typedLinkRegex.replace(this) { match ->
        val kind = match.groupValues[1].lowercase()
        val ref = match.groupValues[2].trim()
        var label = match.groupValues[3].trim()
        if (label.isEmpty()) label = ref
        when (kind) {
            "trip", "trip-plan" -> "[$label](wayli://$kind/$ref)"
            "place" -> {
                val parts = ref.split(",")
                val lat = parts.getOrNull(0)?.trim()?.toDoubleOrNull()
                val lng = parts.getOrNull(1)?.trim()?.toDoubleOrNull()
                if (lat != null && lng != null && parts.size == 2) {
                    "[$label](wayli://place/$lat,$lng)"
                } else {
                    // Malformed coordinate — degrade to plain text, never a
                    // link that cannot resolve.
                    match.value
                }
            }
            else -> match.value
        }
    }