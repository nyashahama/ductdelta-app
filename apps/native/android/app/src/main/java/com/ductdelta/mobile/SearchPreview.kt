package com.ductdelta.mobile

private val searchWhitespace = Regex("""[\s\p{Z}]+""")

// Keep short reports intact, even when the search matched the site or serial.
internal fun searchPreview(text: String, query: String = ""): String {
    if (text.codePointCount(0, text.length) <= 140) return text
    return searchExcerpt(text, query)
}

// A saved manual can list several similar parts in its first 140 characters.
// Show the match in context on every page, even a short one.
internal fun searchExcerpt(text: String, query: String): String {
    val flat = text.trim().replace(searchWhitespace, " ")
    val term = query.trim().replace(searchWhitespace, " ")
    val at = flat.indexOf(term, ignoreCase = true)
    if (term.isEmpty() || at < 0) {
        if (flat.codePointCount(0, flat.length) <= 140) return flat
        return flat.substring(0, flat.offsetByCodePoints(0, 139)).trimEnd() + "…"
    }
    // Prefer a nearby sentence or word boundary to keep a part number intact.
    val prefix = flat.substring(0, at)
    val stop = maxOf(prefix.lastIndexOf(". "), prefix.lastIndexOf("? "), prefix.lastIndexOf("! "))
    val sentence = if (stop < 0) 0 else stop + 2
    val word = prefix.lastIndexOf(' ') + 1
    val start =
        when {
            prefix.codePointCount(sentence, at) <= 18 -> sentence
            prefix.codePointCount(word, at) <= 18 -> word
            else -> at
        }
    val after = at + term.length
    val end = flat.offsetByCodePoints(after, minOf(70, flat.codePointCount(after, flat.length)))
    return (if (start > sentence) "…" else "") +
        flat.substring(start, end) +
        (if (end < flat.length) "…" else "")
}
