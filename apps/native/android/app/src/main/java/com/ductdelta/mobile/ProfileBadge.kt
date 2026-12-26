package com.ductdelta.mobile

import java.text.Normalizer

private val badgeSeparator = Regex("""[\s\p{Z}\u0085]+""")
private val badgeGrapheme = Regex("""\X""")

/** An empty result lets Day and Profile show the account icon. */
fun technicianInitials(name: String): String {
    // A letter can expand when uppercased (ß → SS). Take one grapheme afterwards.
    val upper = Normalizer.normalize(name.uppercase(), Normalizer.Form.NFC)
    val words = upper.split(badgeSeparator).filter { it.isNotEmpty() }
    val first = words.firstOrNull() ?: return ""
    fun initial(word: String) = badgeGrapheme.find(word)?.value.orEmpty()
    return initial(first) + if (words.size > 1) initial(words.last()) else ""
}
