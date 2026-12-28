"""Verify sign-in recovery against the native walkthrough's loopback server."""
import copy
import json
import unittest
from uuid import UUID
from contextlib import closing
from http.client import HTTPConnection
from http.server import ThreadingHTTPServer
from threading import Thread

from unittest.mock import patch

import fixture


class SignInFixtureTests(unittest.TestCase):
    def setUp(self):
        class Handler(fixture.Handler):
            def log_message(self, *args):
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        thread = Thread(target=self.server.serve_forever, args=(0.01,))
        thread.start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(thread.join)
        self.addCleanup(self.server.shutdown)

    def test_all_draft_destinations_use_valid_record_identifiers(self):
        for row in [*fixture.jobs, fixture.prior]:
            with self.subTest(order=row["external_ref"]):
                self.assertEqual(UUID(row["id"]).version,7)
                self.assertEqual(UUID(row["asset_id"]).version,7)
                self.assertEqual(row["details"]["asset"]["id"],row["asset_id"])
                if row["details"]["session"]:
                    self.assertEqual(UUID(row["details"]["session"]["id"]).version,7)
                for report in row["details"]["fix_record_ids"]:
                    self.assertEqual(UUID(report).version,7)
                    self.assertEqual(fixture.routes["/fix-records/"+report]["asset_id"],row["asset_id"])

    def test_end_note_replay_returns_one_log_on_the_job_and_on_day(self):
        def request(path, body=None):
            with closing(HTTPConnection(*self.server.server_address, timeout=3)) as conn:
                conn.request("GET" if body is None else "POST", "/v1"+path, json.dumps(body) if body else None,
                             headers={"Authorization":"Bearer synthetic","Content-Type":"application/json"})
                response = conn.getresponse()
                self.assertIn(response.status, (200, 201))
                return json.load(response)

        # Preserve the shared references between the deployed job and Day.
        routes, jobs = copy.deepcopy((fixture.routes, fixture.jobs))
        with patch.object(fixture,"routes",routes), patch.object(fixture,"jobs",jobs):
            path = "/sessions/walk"
            request("/sessions", dict(id="walk",job_id=fixture.WORK_IDS[0],expected_asset_id=fixture.UNIT_IDS[0],
                                      symptom="Freezer temperature rising",source="typed"))
            body = dict(event_id="finished",reason="escalated",note="Called Sam")
            row = dict(id="row",method="POST",resource_id="walk",path="/v1"+path+"/abandon",body=body)
            for _ in range(2):
                result, = request("/sync",dict(mutations=[row]))["results"]
                self.assertEqual(result["status"],200)
                self.assertEqual(result["body"]["event"]["payload"]["note"], "Called Sam")
            bad = dict(row,body=dict(body,event_id="other",note="Different"))
            self.assertEqual(request("/sync",dict(mutations=[bad]))["results"][0]["status"],409)
            visit = request(path)
            self.assertEqual(visit["equipment_at_start"]["serial"],"A1850")
            self.assertEqual(visit["status"],"abandoned")
            self.assertEqual([e["id"] for e in visit["events"] if e["kind"]=="abandoned"],["finished"])
            job = request("/jobs/"+fixture.WORK_IDS[0])
            self.assertEqual(job["ended_diagnoses"],jobs[1]["details"]["ended_diagnoses"])
            self.assertEqual(job["ended_diagnoses"][0]["reason"],"escalated")
            self.assertNotIn("Called Sam",json.dumps(job))

    def test_similar_sites_are_searchable_by_street(self):
        for q,expected in [("Grove",["32 Grove Street","84 Willow Lane"]),("Willow",["84 Willow Lane"]),("Missing",[])]:
            with closing(HTTPConnection(*self.server.server_address,timeout=3)) as connection:
                connection.request("GET","/v1/sites?limit=50&q="+q,headers={"Authorization":"Bearer synthetic"})
                response=connection.getresponse()
                self.assertEqual(response.status,200)
                self.assertEqual([row["address"] for row in json.load(response)["items"]],expected)

    def test_report_opens_the_logged_reasons_on_the_same_visit_as_the_reading(self):
        with closing(HTTPConnection(*self.server.server_address, timeout=3)) as connection:
            connection.request("GET", "/v1/sessions/" + fixture.ARCHIVE, headers={"Authorization": "Bearer synthetic"})
            response = connection.getresponse()
            self.assertEqual(response.status, 200)
            log = json.load(response)
        self.assertEqual(log["job_id"], fixture.PRIOR)
        self.assertEqual(log["status"], "closed")
        events = log["events"]
        self.assertEqual([event["seq"] for event in events], list(range(1, 8)))
        self.assertEqual(events[2]["payload"]["quantity"], dict(unit="degF", value=72))
        self.assertEqual(events[3]["payload"]["card"]["kind"], "conclude")
        self.assertEqual(events[4]["kind"], "conclusion_rejected")
        self.assertEqual(events[4]["payload"], dict(v=1, card_seq=4, reason="RTU_2 is set to COOL."))
        self.assertEqual(events[5]["payload"]["card"]["kind"], "ask")
        self.assertEqual(events[6]["kind"], "skip")
        self.assertEqual(events[6]["payload"], dict(v=1, for_card_seq=6, reason="no_access", note="Locked door to PANEL_A."))

    def test_history_shows_an_earlier_job_with_the_right_report(self):
        with closing(HTTPConnection(*self.server.server_address, timeout=3)) as connection:
            connection.request("GET","/v1/jobs?assigned=me&view=history&include=details",headers={"Authorization":"Bearer synthetic"})
            response = connection.getresponse()
            self.assertEqual(response.status,200)
            job, = json.load(response)["items"]
            self.assertEqual(job["id"],fixture.PRIOR)
            self.assertEqual(job["details"]["fix_record_id"],fixture.REPORT)
            self.assertEqual(job["closed_at"],"2026-04-16T14:15:00Z")

    def test_job_lookup_filters_by_label_address_or_combined_model(self):
        for q, expected in (("a1850", [fixture.WORK_IDS[0]]), ("Grove%20Street", [fixture.WORK_IDS[0]]),
                            ("freezer", [fixture.WORK_IDS[0]]), ("aero%20ar-48", [fixture.JOB,*fixture.WORK_IDS]),
                            ("absent", [])):
            with closing(HTTPConnection(*self.server.server_address, timeout=3)) as connection:
                connection.request("GET", "/v1/jobs?assigned=me&q=" + q,headers={"Authorization":"Bearer synthetic"})
                response = connection.getresponse()
                self.assertEqual(response.status,200)
                self.assertEqual([job["id"] for job in json.load(response)["items"]],expected)

    def verify(self, **fields):
        body = {"email": "alex@example.test", "client": "mobile", **fields}
        with closing(HTTPConnection(*self.server.server_address, timeout=3)) as connection:
            connection.request("POST", "/v1/auth/email/verify", json.dumps(body),
                               {"Content-Type": "application/json"})
            response = connection.getresponse()
            return response.status, json.load(response)

    def test_rejected_code_can_be_replaced(self):
        status, problem = self.verify(code="654321")
        self.assertEqual(status, 401)
        self.assertEqual(problem["code"], "invalid_code")
        self.assertNotIn("token", problem)
        self.assertEqual(self.verify(code="123456"), (200, dict(fixture.profile, token="synthetic")))

    def test_only_the_mobile_fixture_account_and_exact_code_sign_in(self):
        for fields in [{}, {"code": 123456}, {"code": "123456", "email": "other@example.test"},
                       {"code": "123456", "client": "web"}]:
            with self.subTest(fields=fields):
                self.assertEqual(self.verify(**fields)[0], 401)


if __name__ == "__main__":
    unittest.main()
