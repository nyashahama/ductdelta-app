package com.ductdelta.mobile

data class SiteAddress(val text: String, val maps: String)

fun siteAddress(address: String): SiteAddress? {
    val value = address.trim()
    if (value.isEmpty() || '\u0000' in value) return null
    return SiteAddress(value, query("geo:0,0", "q" to value))
}
