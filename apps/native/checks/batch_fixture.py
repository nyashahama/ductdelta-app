"""Instrument the isolated device fixture for twenty queued visit notes."""
import copy
import json
from time import monotonic, sleep
from uuid import UUID

from device_fixture import DeviceServer, DeviceHandler
from fixture import VISIT, visit
from pace import delay


class QueueLab(DeviceServer):
    def __init__(self, port=0):
        super().__init__(("127.0.0.1", port), Batch)
        self.active = False
        self.failures = []
        self.batch = {}
        self.history = []
        self.expected = []
        self.initial_size = len(self.log)
        self.active_keys = set()

    def begin(self, expected, lose):
        assert len(expected) == len(set(expected)) == 20
        with self.lock:
            self.offline = True
            self.active = False
            self.expected = expected
            self.lose = lose
            self.attempts = []
            self.release = None
            self.accepted = None
            self.offline_poll.clear()
            self.start_count = len(self.log)

    def reconnect(self):
        with self.lock:
            assert self.offline and len(self.log) == self.start_count and self.offline_poll.is_set()
            self.release = monotonic()
            self.active = True
            self.offline = False
        return self.release

    def commit(self, row):
        key = row["id"]
        event = row["body"]
        assert UUID(key).version == 7 and key == row["idempotency_key"]
        assert row["method"] == "POST" and row["path"] == f"/v1/sessions/{VISIT}/events"
        assert row["resource_id"] == VISIT and event["kind"] == "note"
        assert UUID(event["id"]).version == 7 and event["client_created_at"]
        if key in self.batch:
            original, receipt = self.batch[key]
            assert row == original, "idempotent replay changed a saved mutation"
            return receipt, True
        assert event["id"] not in self.active_keys
        i = len(self.log) - self.start_count
        assert i < 20 and event["payload"] == dict(v=1, text=self.expected[i]), (i, event["payload"])
        self.active_keys.add(event["id"])
        note = dict(event, seq=len(self.log)+1, actor="tech", actor_user_id="tech",
                    created_at="2026-07-01T12:15:00Z")
        receipt = dict(id=key, status=201, body=dict(session=visit, event=note))
        self.log.append(note)
        self.batch[key] = (copy.deepcopy(row), receipt)
        return receipt, False

    def verify(self):
        with self.lock:
            assert not self.failures and self.accepted and self.release
            notes = self.log[self.start_count:]
            assert [e["payload"]["text"] for e in notes] == self.expected
            assert [e["seq"] for e in notes] == list(range(self.start_count+1, self.start_count+21))
            assert len({e["id"] for e in notes}) == 20
            assert len(self.batch) == len(self.active_keys) == len(self.log) - self.initial_size
            assert sum(x["count"]-x["replayed"] for x in self.attempts) == 20
            assert sum(x["dropped"] for x in self.attempts) == int(self.lose)
            assert sum(x["replayed"] for x in self.attempts) >= sum(x["count"] for x in self.attempts if x["dropped"])
            self.active = False
            record = dict(ordered=self.expected, keys=len(notes), loss=self.lose,
                          accepted=round(self.accepted-self.release, 3), attempts=self.attempts)
            self.history.append(record)
            return record


class Batch(DeviceHandler):
    def log_message(self, *_):
        pass

    def sync(self, body):
        lab = self.server
        size = int(self.headers["Content-Length"])
        began = monotonic()
        sleep(delay(size))
        with lab.lock:
            try:
                assert not lab.offline and lab.active and lab.release is not None
                rows = body["mutations"]
                assert rows and len(rows) <= 20
                receipts, seen = zip(*(lab.commit(row) for row in rows))
                reply = dict(results=receipts)
                dropped = lab.lose and not lab.attempts
                n = len(json.dumps(reply).encode())
                sample = dict(count=len(rows), replayed=sum(seen), dropped=dropped,
                              request=size, response=0 if dropped else n,
                              start=round(began-lab.release, 3), commit=round(monotonic()-lab.release, 3))
                lab.attempts.append(sample)
                if len(lab.log) == lab.start_count + 20 and lab.accepted is None:
                    lab.accepted = monotonic()
                print("Sync", sample, flush=True)
            except Exception as exc:
                lab.failures.append(repr(exc))
                raise
        if dropped:
            self.close_connection = True
            return
        sleep(delay(n))
        return self.respond(reply)

# Restrict the TLS fixture to this job's emulator alias for host loopback.
import ssl
import threading


class HandoffLab(QueueLab):
    def __init__(self, identity, port=8787):
        super().__init__(port)
        self.RequestHandlerClass = HandoffHandler
        self.start_count = self.initial_size
        self.expected = ["Filter", "Damper", "Pump", "Panel", "Coil"]
        self.hold = None
        self.waiting = threading.Event()
        self.drop = threading.Event()
        self.attempts = []
        self.context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        self.context.load_cert_chain(identity/"server.crt", identity/"server.key")
        self.accepted = 0
        self.reused = 0

    def finish_request(self, request, address):
        request.settimeout(160)
        with self.context.wrap_socket(request,server_side=True) as stream:
            super().finish_request(stream, address)

    def handle_error(self, request, address):
        import sys
        issue = sys.exc_info()[1]
        if isinstance(issue, (BrokenPipeError, ConnectionResetError, ssl.SSLEOFError)):
            return
        self.failures.append(str(issue)[:60])
        super().handle_error(request, address)


class HandoffHandler(DeviceHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *_):
        pass

    def setup(self):
        super().setup()
        with self.server.lock:
            self.server.accepted += 1
            self.number = self.server.accepted
            self.requests = 0

    def parse_request(self):
        if not super().parse_request():
            return False
        self.requests += 1
        if self.requests == 2:
            with self.server.lock:
                self.server.reused += 1
        return True

    def sync(self, body):
        lab = self.server
        with lab.lock:
            row, = body['mutations']
            result, replayed = lab.commit(row)
            value = row["body"]["payload"]["text"]
            hold = lab.hold == value and not replayed
            attempt = dict(text=value, replayed=replayed, held=hold,
                           socket=self.number, when=monotonic())
            print("Recorded",attempt,flush=True)
            lab.attempts.append(attempt)
            if hold:
                lab.waiting.set()
        if hold:
            if not lab.drop.wait(timeout=35):
                lab.failures.append("network change did not arrive")
            self.close_connection = True
            return
        self.respond(dict(results=[result]))
