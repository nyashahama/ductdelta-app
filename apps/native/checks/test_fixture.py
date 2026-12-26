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
