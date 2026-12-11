package io.github.nimbleflux.wayli.feature.assistant

import kotlin.test.Test
import kotlin.test.assertEquals

class TypedLinksTest {

    @Test
    fun `rewrites a trip link`() {
        assertEquals(
            "Open [Amsterdam trip](wayli://trip/abc-123) for details.",
            rewriteTypedLinks("Open [trip:abc-123|Amsterdam trip] for details."),
        )
    }

    @Test
    fun `rewrites a trip-plan link to the trip scheme`() {
        assertEquals(
            "[Lisbon](wayli://trip-plan/t-9) — plan ready.",
            rewriteTypedLinks("[trip-plan:t-9|Lisbon] — plan ready."),
        )
    }

    @Test
    fun `rewrites a place link`() {
        assertEquals(
            "[Collosseum](wayli://place/41.8902,12.4922)",
            rewriteTypedLinks("[place:41.8902,12.4922|Collosseum]"),
        )
    }

    @Test
    fun `kind is case-insensitive and scheme lowercased`() {
        assertEquals(
            "[Rome](wayli://trip/r-1)",
            rewriteTypedLinks("[TRIP:r-1|Rome]"),
        )
    }

    @Test
    fun `ref and label are trimmed`() {
        assertEquals(
            "[Paris](wayli://trip/p-1)",
            rewriteTypedLinks("[trip: p-1 |Paris]"),
        )
    }

    @Test
    fun `blank label degrades to the ref`() {
        assertEquals(
            "[t-5](wayli://trip/t-5)",
            rewriteTypedLinks("[trip:t-5| ]"),
        )
    }

    @Test
    fun `malformed place coordinates are left as written`() {
        val noComma = "[place:52.3|Somewhere]"
        assertEquals(noComma, rewriteTypedLinks(noComma))
        val notNumeric = "[place:north,east|Nowhere]"
        assertEquals(notNumeric, rewriteTypedLinks(notNumeric))
        val threeParts = "[place:1,2,3|Odd]"
        assertEquals(threeParts, rewriteTypedLinks(threeParts))
    }

    @Test
    fun `unknown kinds are left as written`() {
        val unknown = "[widget:42|Thing]"
        assertEquals(unknown, rewriteTypedLinks(unknown))
    }

    @Test
    fun `malformed syntax is left as written`() {
        val noLabel = "[trip:abc-123]"
        assertEquals(noLabel, rewriteTypedLinks(noLabel))
        val noPipe = "[trip:abc-123|]"
        assertEquals(noPipe, rewriteTypedLinks(noPipe))
    }

    @Test
    fun `rewrites several links in one text`() {
        assertEquals(
            "Visit [Rome](wayli://trip/r-1) then [Paris](wayli://trip/p-2).",
            rewriteTypedLinks("Visit [trip:r-1|Rome] then [trip:p-2|Paris]."),
        )
    }

    @Test
    fun `fenced code blocks are never rewritten`() {
        val input = """
            Example:
            ```
            [trip:abc|Not a link]
            ```
            Real one: [trip:abc|Link].
        """.trimIndent()
        val expected = """
            Example:
            ```
            [trip:abc|Not a link]
            ```
            Real one: [trip:abc|Link].
        """.trimIndent().replace("[trip:abc|Link]", "[Link](wayli://trip/abc)")
        assertEquals(expected, rewriteTypedLinks(input))
    }

    @Test
    fun `text without brackets is returned untouched`() {
        val input = "No links here, just prose."
        assertEquals(input, rewriteTypedLinks(input))
    }

    @Test
    fun `regular markdown links are untouched`() {
        val input = "See [the docs](https://example.com)."
        assertEquals(input, rewriteTypedLinks(input))
    }
}