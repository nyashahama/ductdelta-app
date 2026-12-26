package com.ductdelta.mobile

import org.junit.Assert.assertEquals
import org.junit.Test

class ProfileBadgeTests {
    @Test
    fun firstAndLastNamesOnly() {
        assertEquals("AR", technicianInitials("  Alex   Sam Rivera "))
        assertEquals("WW", technicianInitials("wen\u00a0wang"))
        assertEquals("李", technicianInitials("李"))
        assertEquals("", technicianInitials(" \t\n\u00a0"))
        assertEquals("", technicianInitials(""))
    }

    @Test
    fun oneGraphemePerNameAfterUppercasing() {
        assertEquals("ÉD", technicianInitials("éloïse d’Arcy"))
        assertEquals("ÁG", technicianInitials("a\u0301ngel Gómez"))
        assertEquals("SW", technicianInitials("ßilva West"))
        assertEquals("X\u0301𐐀", technicianInitials("x\u0301a 𐐨da"))
        assertEquals("👩🏾‍🔧L", technicianInitials("👩🏾‍🔧 Lee"))
    }
}
