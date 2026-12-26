"""Run the native report editor's HTTP contract against the loopback fixture."""
import json
import unittest
from concurrent.futures import ThreadPoolExecutor
from http.client import HTTPConnection
from http.server import ThreadingHTTPServer
from threading import Thread

import fixture


PATH = f"/v1/fix-records/{fixture.REPORT}"
KEY = "0190a000-0000-7000-8000-000000000001"
OTHER = "0190a000-0000-7000-8000-000000000002"
PATCH = dict(root_cause="Blocked filter", action="Changed filter.", service_result="restored",
             notes="Verification: Supply air measured 54 °F", fault_codes=["E7"],
             parts_used=[dict(part_number="FL-12", description=None, quantity=2)], refrigerant=[])


class ReportFixtureTests(unittest.TestCase):
    def setUp(self):
        class Handler(fixture.Handler):
            report = fixture.ReportEdits()

            def log_message(self, *args):
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        thread = Thread(target=self.server.serve_forever, args=(0.01,))
        thread.start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(thread.join)
        self.addCleanup(self.server.shutdown)

    def request(self, body=None, *, key=KEY, match='"1"', token="Bearer synthetic", path=PATH):
        headers = {"Authorization": token, "Content-Type": "application/json",
                   "Idempotency-Key": key, "If-Match": match}
        conn = HTTPConnection(*self.server.server_address, timeout=3)
        try:
            payload = body if body is None or isinstance(body, bytes) else json.dumps(body).encode()
            conn.request("GET" if body is None else "PATCH", path, payload,
                         {k: v for k, v in headers.items() if v is not None})
            response = conn.getresponse()
            return response.status, json.load(response)
        finally:
            conn.close()

    def test_edit_and_retry_after_another_save(self):
        _, original = self.request()
        status, first = self.request(PATCH)
        self.assertEqual(status, 200)
        self.assertEqual(first, {**original, **PATCH, "version": 2, "fsm_summary": first["fsm_summary"]})
        self.assertIn(PATCH["action"], first["fsm_summary"])
        self.assertEqual(self.request(), (200, first))
        _, unit = self.request(path=f"/v1/assets/{fixture.UNIT}")
        self.assertEqual(unit["history"][0]["root_cause"], PATCH["root_cause"])

        status, second = self.request({"action": "Checked fan."}, match='"2"', key=OTHER)
        self.assertEqual(status, 200)
        self.assertEqual((second["version"], second["root_cause"]), (3, PATCH["root_cause"]))
        self.assertEqual(self.request(dict(reversed(PATCH.items()))), (200, first))
        self.assertEqual(self.request(PATCH, token=None)[0], 401)
        for body, match in [(PATCH, '"2"'), (dict(PATCH, action="Other work."), '"1"')]:
            status, problem = self.request(body, match=match)
            self.assertEqual((status, problem["code"]), (409, "idempotency_mismatch"))
        self.assertEqual(self.request(), (200, second))

    def test_competing_office_edit_once_then_explicit_resubmission(self):
        _, original = self.request()
        draft = dict(PATCH, root_cause="Airflow CoNfLiCt at filter")
        status, problem = self.request(draft)
        self.assertEqual(status, 412)
        self.assertEqual(problem["code"], "version_mismatch")
        current = problem["current"]
        self.assertEqual(current, dict(original, version=2, action="Office checked the replacement filter.",
                                       fsm_summary=current["fsm_summary"]))
        self.assertEqual(self.request(), (200, current))
        self.assertEqual(self.request(draft), (412, problem))
        self.assertEqual(self.request(PATCH, key=OTHER), (412, problem))
        status, latest = self.request(draft, key=OTHER, match='"2"')
        self.assertEqual(status, 200)
        self.assertEqual((latest["version"], latest["root_cause"]), (3, draft["root_cause"]))

    def test_stale_save_does_not_trigger_the_office_edit(self):
        status, saved = self.request(PATCH)
        self.assertEqual(status, 200)
        draft = {"root_cause": "Filter conflict"}
        status, stale = self.request(draft, key=OTHER)
        self.assertEqual((status, stale["current"]), (412, saved))
        status, competing = self.request(draft, key=OTHER, match='"2"')
        current = competing["current"]
        self.assertEqual((status, current["version"], current["root_cause"]), (412, 3, PATCH["root_cause"]))
        self.assertEqual(current["action"], "Office checked the replacement filter.")
        self.assertEqual(self.request(), (200, current))

    def test_two_technicians_cannot_overwrite_the_same_revision(self):
        with ThreadPoolExecutor(2) as pool:
            replies = list(pool.map(lambda key: self.request(PATCH, key=key), [KEY, OTHER]))
        self.assertCountEqual([status for status, _ in replies], [200, 412])
        self.assertEqual(dict(replies)[412]["current"], dict(replies)[200])
        self.assertEqual(self.request(), (200, dict(replies)[200]))

    def test_invalid_requests_never_change_the_report(self):
        original = self.request()
        for arguments, expected in [({"token": None}, 401), ({"token": "Bearer other"}, 401),
                                    ({"path": PATH + "-other"}, 404), ({"key": None}, 400),
                                    ({"key": "bad"}, 400), ({"key": KEY.replace("-7", "-4")}, 400),
                                    ({"match": None}, 400), ({"match": "1"}, 400), ({"match": '"0"'}, 400)]:
            with self.subTest(arguments=arguments):
                self.assertEqual(self.request(PATCH, **arguments)[0], expected)
        self.assertEqual(self.request(b"{")[0], 400)
        for invalid in [{}, [], {"version": 3}, {"id": "other"}, {"action": " "},
                        {"root_cause": None}, {"root_cause": "x" * 2001}, {"service_result": "pending"},
                        {"notes": 2}, {"fault_codes": "E7"}, {"fault_codes": [False]},
                        {"parts_used": [dict(part_number="FL-12", quantity=False)]},
                        {"refrigerant": [dict(refrigerant="R410A", charged_lb=-1, recovered_lb=1)]}]:
            with self.subTest(invalid=invalid):
                self.assertEqual(self.request(invalid)[0], 422)
        self.assertEqual(self.request(), original)


if __name__ == "__main__":
    unittest.main()
