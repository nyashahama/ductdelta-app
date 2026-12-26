package com.ductdelta.mobile

import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

class ReportSafetyTests {
    @Test fun correctedReadingPreservesBothChecksButRetiresUndo() {
        val draft = mapOf("_evidence" to "original","result" to "restored","restored" to "Ran two cycles",
            "unverified" to "No power on arrival","after" to "","previousAfter" to "48.5","notes" to "Filter dirty")
        val reviewed = reviewRepair(draft,"corrected",false)
        assertNull(reviewed["result"])
        assertNull(reviewed["previousAfter"])
        for (key in listOf("restored","unverified","notes")) assertEquals(draft[key],reviewed[key])
        assertEquals(reviewed,reviewRepair(reviewed,"corrected",false))
    }

    @Test fun safetyStopAfterCorrectionStillWithholdsDisputedSuggestion() {
        val draft = mapOf("_evidence" to "original","proposal" to "Fan motor","accepted" to "yes","root_cause" to "Fan motor",
            "action" to "Replace motor","parts" to "1","part0" to "M-1","qty0" to "1","notes" to "Fan stalled")
        val corrected = reviewRepair(draft,"corrected",false)
        val stopped = reviewRepair(corrected,"held",true)
        for (key in listOf("root_cause","action","part0","qty0","accepted","result")) assertNull(key,stopped[key])
        assertEquals(draft["notes"],stopped["notes"])
        assertNotNull(stopped["_original"])
        assertEquals(corrected["_original"],stopped["_original"])
    }

    private val proposal = json("""
        {"id":"visit","job_id":"job","status":"concluded","step_count":1,"events":[
          {"seq":1,"kind":"symptom","payload":{"text":"Fan stalled"}},
          {"seq":2,"kind":"step_card","payload":{"step_number":1,"for_seq":1,
           "validation":{"evidence_reviewed":true,"unverified_claims":false,"escalation":false},
           "card":{"kind":"conclude","title":"Motor fault","instruction":"Review the motor",
             "citations":[{"source":"page","id":"page","claim":"Fan motor","verified":true}],
             "conclusion":{"cause":"Fan motor","action":"Replace motor","confidence":0.8}}}}
        ]}
    """)

    @Test fun onlyAnExplicitQueuedAcceptanceOfThisCardCanSupplyTheCause() {
        fun queued(seq:Int,decision:String) = change("visit","/sessions/visit/conclusion",
            obj("event_id" to uuid7(),"card_seq" to seq,"decision" to decision))
        val accept = queued(2,"accept")
        assertNull(acceptedCause(proposal))
        assertEquals("Fan motor",acceptedCause(sessionView(proposal,listOf(accept))))
        assertNull(acceptedCause(sessionView(proposal,listOf(queued(1,"accept")))))
        assertNull(acceptedCause(sessionView(proposal,listOf(queued(2,"reject")))))
        val refused = accept.adding(obj("status" to 409,"error" to "Changed"))
        assertNull(acceptedCause(sessionView(proposal,listOf(refused))))
    }

    @Test fun feedbackOnlyWithdrawsAcceptanceForAnAlternativeOrSafetyStop() {
        val decision = obj("seq" to 3,"kind" to "conclusion_accepted","payload" to obj("card_seq" to 2))
        val accepted = proposal.adding(obj("events" to JSONArray(proposal.rows("events")).put(decision)))
        fun feedback(reason:String,alternative:Boolean):Record {
            val payload = obj("for_card_seq" to 2,"reason" to reason,"request_alternative" to alternative)
            return sessionView(accepted,listOf(event("visit","feedback",payload)))
        }
        assertEquals("Fan motor",acceptedCause(accepted))
        assertEquals("Fan motor",acceptedCause(feedback("other",false)))
        assertNull(acceptedCause(feedback("other",true)))
        assertNull(acceptedCause(feedback("unsafe_suggestion",false)))
    }
}
