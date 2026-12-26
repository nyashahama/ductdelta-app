package com.ductdelta.mobile

import org.junit.Assert.*
import org.junit.Test

class SiteAddressTests {
    @Test
    fun onlyTheTrimmedAddressIsSentInASingleSearch() {
        val raw = "12 A+B & West #4\nSão Paulo?x=3"
        val address = checkNotNull(siteAddress(" \n$raw  "))
        assertEquals(raw, address.text)
        assertEquals(
            "geo:0,0?q=12%20A%2BB%20%26%20West%20%234%0AS%C3%A3o%20Paulo%3Fx%3D3",
            address.maps,
        )
        assertNull(siteAddress(" \n\t "))
        assertNull(siteAddress("12\u0000 Main St"))
    }
}
