"""Verify sign-in recovery against the native walkthrough's loopback server."""
import json
import unittest
from contextlib import closing
from http.client import HTTPConnection
from http.server import ThreadingHTTPServer
from threading import Thread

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

    def test_similar_sites_are_searchable_by_street(self):
        for q,expected in [("Grove",["32 Grove Street","84 Willow Lane"]),("Willow",["84 Willow Lane"]),("Missing",[])]:
            with closing(HTTPConnection(*self.server.server_address,timeout=3)) as connection:
                connection.request("GET","/v1/sites?limit=50&q="+q,headers={"Authorization":"Bearer synthetic"})
                response=connection.getresponse()
                self.assertEqual(response.status,200)
                self.assertEqual([row["address"] for row in json.load(response)["items"]],expected)

    def test_history_shows_an_earlier_job_with_the_right_report(self):
        with closing(HTTPConnection(*self.server.server_address, timeout=3)) as connection:
            connection.request("GET","/v1/jobs?assigned=me&view=history&include=details",headers={"Authorization":"Bearer synthetic"})
            response = connection.getresponse()
            self.assertEqual(response.status,200)
            job, = json.load(response)["items"]
            self.assertEqual(job["id"],"prior")
            self.assertEqual(job["details"]["fix_record_id"],"report")
            self.assertEqual(job["closed_at"],"2026-04-16T14:15:00Z")

    def test_job_lookup_filters_by_label_address_or_combined_model(self):
        for q, expected in (("a1850", ["work0"]), ("Grove%20Street", ["work0"]),
                            ("freezer", ["work0"]), ("aero%20ar-48", ["job","work0","work1","work2"]),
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
