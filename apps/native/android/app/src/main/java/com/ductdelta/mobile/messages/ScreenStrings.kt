package com.ductdelta.mobile

val Page.title: String
    get() =
        when (this) {
            Page.DAY -> "Day"
            Page.LIBRARY -> "Library"
            Page.PROFILE -> "Profile"
            Page.NEW -> "New job"
            Page.FIND -> "Find a job"
            Page.HISTORY -> "History"
            Page.JOB -> "Work order"
            Page.UNIT -> "Equipment"
            Page.IDENTIFY -> "Identify unit"
            Page.START -> "Start diagnosis"
            Page.VISIT -> "Diagnosis"
            Page.REPAIR -> "Repair report"
            Page.PLAN -> "Follow-up"
            Page.REPORT -> "Service report"
            Page.DOCUMENT -> "Manual page"
            Page.SYNC -> "Sync"
            Page.DEVICES -> "Signed-in devices"
            Page.DRAFTS -> "Saved drafts"
            Page.HELP -> "Ask a lead"
            Page.INBOX -> "Lead inbox"
            Page.REPLY -> "Visit question"
            Page.EVIDENCE -> "Visit evidence"
            Page.LOG -> "Visit log"
            Page.CORRECT -> "Unsent report"
            Page.ACCOUNT -> "App details"
            Page.SIGNOUT -> "Sign out"
            Page.READING -> "Meter reading"
            Page.EDIT -> "Edit report"
        }
