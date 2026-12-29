"""Model serialization time and 154 ms RTT on the disposable native queue test.

Only POST /v1/sync is paced. Apply latency once per direction and account
for the exact HTTP entity bytes. This is an application-level timing check.
It cannot measure radio transitions, packet loss, TLS or phone storage.
"""
from contextlib import closing, contextmanager
from http.client import HTTPConnection
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import re
from threading import Thread
from time import monotonic, sleep as pause


def delay(size):
    return 0.077 + size * 8 / 384_000


class QueueHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *args):
        # Do not echo URLs for the synthetic test inbox.
        pass

    def dispatch(self):
        start = monotonic()
        if not self.path.startswith(("/v1/", "/__e2e/code?")):
            return self.send_error(404)
        if self.headers.get("Transfer-Encoding") or not self.headers.get("Content-Length", "0").isdigit():
            return self.send_error(400)
        size = int(self.headers.get("Content-Length", "0"))
        if size > 1024 * 1024:
            return self.send_error(413)
        data = self.rfile.read(size)
        sync = self.command == "POST" and self.path == "/v1/sync"
        skip = {"connection", "host", "keep-alive", "transfer-encoding", "content-length", "expect"}
        headers = {k:v for k, v in self.headers.items() if k.lower() not in skip}
        if sync:
            pause(delay(size))
        with closing(HTTPConnection("127.0.0.1", self.server.target, timeout=30)) as api:
            api.request(self.command, self.path, data or None, headers)
            reply = api.getresponse()
            body = reply.read()
            accepted = monotonic() - start
            if sync:
                pause(delay(len(body)))
                self.server.samples.append((size, len(body), reply.status, accepted, monotonic() - start))
            self.send_response_only(reply.status)
            for name, value in reply.getheaders():
                if name.lower() not in skip:
                    self.send_header(name, value)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

    do_GET = do_POST = dispatch


@contextmanager
def paced_queue(origin):
    match = re.fullmatch(r"http://127\.0\.0\.1:([1-9][0-9]{0,4})", origin)
    if not match or int(match[1]) > 65535:
        raise ValueError("Expected a disposable loopback API")
    with ThreadingHTTPServer(("127.0.0.1", 0), QueueHandler) as server:
        server.target = int(match[1])
        server.samples = []
        thread = Thread(target=server.serve_forever, args=(0.05,))
        thread.start()
        try:
            yield "http://127.0.0.1:" + str(server.server_port), server.samples
        finally:
            server.shutdown()
            thread.join()
