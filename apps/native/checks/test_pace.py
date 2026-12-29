"""Measure only local, synthetic native sync requests."""
import contextlib
import http.client
import json
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest.mock import patch
from urllib.parse import urlsplit

import pace


class Source(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        self.send_response(200)
        self.end_headers()
        self.wfile.write(b"{}")

    def do_POST(self):
        self.server.sample = (self.path, self.headers.get("X-Request-ID"),
                              self.rfile.read(int(self.headers["Content-Length"])))
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Retry-After", "3")
        self.end_headers()
        self.wfile.write(b'{"results":[]}')


class TimingTests(unittest.TestCase):
    def test_limit_to_the_disposable_api(self):
        for origin in ("https://some.example", "http://localhost", "http://127.0.0.1:8787@some.example",
                       "http://127.0.0.1:8787/extra", "http://127.0.0.1:65536"):
            with self.subTest(origin=origin), self.assertRaises(ValueError), pace.paced_queue(origin):
                self.fail("Rejected before opening a listener")

    def test_both_directions_include_the_latency_and_serialization(self):
        self.assertAlmostEqual(1.077, pace.delay(48_000))
        self.assertAlmostEqual(0.077, pace.delay(0))

    def test_messages_are_preserved_and_only_sync_is_timed(self):
        data = json.dumps({"mutations": [{"id":str(i)} for i in range(20)]}).encode()
        with ThreadingHTTPServer(("127.0.0.1", 0), Source) as upstream:
            thread = threading.Thread(target=upstream.serve_forever, args=(0.01,))
            thread.start()
            try:
                origin = "http://127.0.0.1:" + str(upstream.server_port)
                with pace.paced_queue(origin) as (url, samples), patch("pace.pause") as hold:
                    with contextlib.closing(http.client.HTTPConnection("127.0.0.1", urlsplit(url).port, timeout=3)) as link:
                        link.request("GET", "/v1/me")
                        self.assertEqual(link.getresponse().read(), b"{}")
                        hold.assert_not_called()
                        link.request("POST", "/v1/sync", data, {"X-Request-ID": "abc"})
                        response = link.getresponse()
                        self.assertEqual(response.status, 200)
                        self.assertEqual(response.headers["Retry-After"], "3")
                        out = response.read()
                        self.assertEqual(out, b'{"results":[]}')
                        self.assertEqual(upstream.sample, ("/v1/sync", "abc", data))
                        self.assertEqual([call.args[0] for call in hold.call_args_list],
                                         [pace.delay(len(data)), pace.delay(len(out))])
                        self.assertEqual(len(samples), 1)
                        self.assertEqual(samples[0][:2], (len(data), len(out)))
                        link.request("GET", "/admin")
                        self.assertEqual(link.getresponse().status, 404)
            finally:
                upstream.shutdown()
                thread.join()
