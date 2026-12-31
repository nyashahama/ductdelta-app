package com.ductdelta.mobile

import org.junit.Assert.*
import org.junit.Test

class SearchEntryTests {
    @Test
    fun lateKeystrokesCannotUndoClearOrWriteToTheNextSearch() {
        val edits = InputEdits()
        var query = ""
        val typing = edits.onChange { query = it }
        typing("E")
        typing("E7")
        assertEquals("E7", query)
        edits.reset()
        query = ""
        typing("E7")
        assertEquals("", query)
        val newSearch = edits.onChange { query = it }
        newSearch("E9")
        typing("E7")
        assertEquals("E9", query)
        edits.reset()
        query = ""
        newSearch("E9")
        assertEquals("", query)
    }

    @Test
    fun onlySearchFieldsRetireTheirResults() {
        for ((page, key) in
            listOf(
                Page.LIBRARY to "q",
                Page.LIBRARY to "modelQuery",
                Page.NEW to "siteQuery",
                Page.FIND to "q",
                Page.IDENTIFY to "unit",
            )) assertTrue(Route(page).searchInput(key))
        assertFalse(Route(Page.READING).searchInput("unit"))
        assertFalse(Route(Page.NEW).searchInput("site"))
        assertFalse(Route(Page.JOB).searchInput("q"))
        assertFalse(Route(Page.LIBRARY).searchInput("document"))
        assertTrue(Route(Page.LIBRARY).resetSearch("document"))
        assertTrue(Route(Page.IDENTIFY).resetSearch("unit"))
        for (key in listOf("site", "manufacturer", "model")) assertTrue(
            Route(Page.IDENTIFY).resetSearch(key)
        )
        assertFalse(Route(Page.NEW).resetSearch("site"))
        assertFalse(Route(Page.IDENTIFY).resetSearch("voltage"))
        assertTrue(Route(Page.NEW).resetSearch("siteQuery"))
        assertFalse(Route(Page.READING).resetSearch("unit"))
        assertFalse(Route(Page.LIBRARY).resetSearch("modelQuery"))
    }
}
