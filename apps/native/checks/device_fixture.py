"""Launch a single isolated device tour with lost replies and rate limits.

The public preview fixture has no link controls. Only the device walkthroughs
use this subclass. Neither app knows about the controls or receives a test flag.
"""
import json
from threading import Event, Lock
from uuid import UUID

import upgrade
from fixture import JOB, VISIT, Handler, ThreadingHTTPServer, events, visit


class DeviceServer(ThreadingHTTPServer):
    def __init__(self, address, handler, *, log=None):
        if address[0] != "127.0.0.1":
            raise ValueError("The walkthrough only runs on loopback")
        super().__init__(address, handler)
        self.log = events if log is None else log
        self.lock = Lock()
        self.offline = False
        self.sync_on_refresh = False
        self.offline_poll = Event()
        self.poll_gate = None
        self.poll_verified = False
        self.retired = False
        self.checking = Event()
        self.account_ready = Event()
        self.account_ready.set()
        self.checking_day = Event()
        self.opened_saved = Event()
        self.day_ready = Event()
        self.day_ready.set()
        self.reply_age = 0
        self.checking_job = Event()
        self.job_ready = Event()
        self.job_ready.set()
        self.original = None
        self.receipt = None
        self.replayed = False
        self.rate_limited = False
        self.photo_slot = False
        self.uploaded = False
        self.photo_event = None
        self.linked = None
        self.first_check = None
        self.streaming = Event()
        self.release_check = Event()
        self.refreshed = Event()
        self.refresh_missed = Event()


class DeviceHandler(Handler):
    def respond(self, obj, status=200):
        gate = getattr(self, "held_read", None)
        if status != 200 or gate is None or gate.is_set():
            return super().respond(obj, status)

        # A slow simulator can spend longer taking its first accessibility
        # snapshot than the apps' 35 second idle timeout. Send legal leading
        # JSON whitespace so the connection stays active, but withhold every
        # byte of the record until the test releases it. Never wait forever.
        data = json.dumps(obj).encode()
        pulses = 12
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data) + pulses))
        self.end_headers()
        try:
            for remaining in reversed(range(pulses)):
                self.wfile.write(b" ")
                if gate.wait(timeout=10):
                    self.wfile.write(b" " * remaining + data)
                    return
        except (BrokenPipeError, ConnectionResetError):
            # Leaving Day can cancel its read while the job opens.
            return
        # Fail the incomplete read if the controller never returns.
        self.close_connection = True
        gate.set()

    def question_age(self):
        return self.server.reply_age

    def lead_action(self):
        # The job is a parent read on the way to the answer. Pause it
        # while the technician opens the cancellation prompt.
        server = self.server
        with self.change_lock:
            messages = self.sample_history()["requests"]
            pending = (len(messages) == 1 and messages[0]["question"] == "Review panel access"
                       and messages[0]["status"] == "sent" and not server.job_ready.is_set())
        if self.path.endswith("/await-reply"):
            checking = pending and server.checking_job.wait(timeout=32) and not server.job_ready.is_set()
            if not checking:
                server.job_ready.set()
            return self.respond({"checking": checking}, 200 if checking else 409)
        if self.path.endswith("/acknowledge"):
            if not pending or not server.checking_job.is_set():
                return self.respond({}, 409)
            server.reply_age = 15
            server.job_ready.set()
            return self.respond({"acknowledged": True})
        if len(messages) != 1 or messages[0]["status"] != "acknowledged":
            return self.respond({}, 409)
        server.reply_age = 30
        self.respond({"answered": True})

    def parse_request(self):
        if not super().parse_request():
            return False
        server = self.server
        if self.command == "GET" and self.path in ("/__field/await-reply", "/__field/acknowledge", "/__field/answer"):
            self.lead_action()
            return False
        if self.command == "GET" and self.path in ("/__field/hold-account", "/__field/resume-account"):
            if self.path.endswith("/hold-account"):
                server.checking.clear()
                server.account_ready.clear()
            else:
                server.account_ready.set()
            self.respond({"ready":server.account_ready.is_set()})
            return False
        if self.command == "GET" and self.path in ("/__field/hold-day", "/__field/resume-day"):
            if self.path.endswith("/hold-day"):
                server.opened_saved.clear()
                server.checking_day.clear()
                server.day_ready.clear()
            else:
                server.day_ready.set()
            self.respond({"ready": server.day_ready.is_set(), "opened": server.opened_saved.is_set()})
            return False
        if self.command == "GET" and self.path in ("/__field/hold-job", "/__field/resume-job"):
            if self.path.endswith("/hold-job"):
                server.checking_job.clear()
                server.job_ready.clear()
            else:
                server.job_ready.set()
            self.respond({"ready": server.job_ready.is_set(), "requested": server.checking_job.is_set()})
            return False
        if self.command == "GET" and self.path in ("/__field/disconnect", "/__field/reconnect"):
            with server.lock:
                server.offline = self.path.endswith("/disconnect")
                server.sync_on_refresh = False
                server.poll_verified = False
            self.respond({"connected": not server.offline})
            return False
        if self.command == "GET" and self.path in ("/__field/retire", "/__field/support"):
            with server.lock:
                server.retired = self.path.endswith("/retire")
            self.respond({"retired": server.retired})
            return False
        if self.command == "GET" and self.path == "/__field/release-check":
            if not server.streaming.is_set():
                self.respond({"streaming": False}, 409)
            else:
                server.release_check.set()
                self.respond({"streaming": True})
            return False
        if self.command == "GET" and self.path == "/__field/resume-offline-poll":
            with server.lock:
                held = server.poll_gate is not None and server.offline_poll.is_set()
                if held:
                    server.poll_gate.set()
                    server.poll_gate = None
            self.respond({"held": held}, 200 if held else 409)
            return False
        if self.command == "GET" and self.path in ("/__field/await-offline-poll", "/__field/hold-offline-poll"):
            # Hold one account check while a saved page opens. Only a later,
            # separate failed poll in Sync can prepare the manual retry.
            hold = self.path.endswith("/hold-offline-poll")
            key = "held" if hold else "checked"
            with server.lock:
                pending = (server.offline and server.original is not None and server.poll_gate is None
                           and not server.replayed and not server.sync_on_refresh)
                if pending:
                    server.offline_poll.clear()
                    server.poll_verified = False
                    if hold:
                        server.poll_gate = Event()
            if not pending:
                self.respond({key: False}, 409)
                return False
            checked = server.offline_poll.wait(timeout=55)
            with server.lock:
                checked = checked and server.offline and not server.replayed
                if hold and not checked and server.poll_gate is not None:
                    server.poll_gate.set()
                    server.poll_gate = None
                server.poll_verified = checked and not hold
            self.respond({key: checked}, 200 if checked else 504)
            return False
        if self.command == "GET" and self.path == "/__field/sync-on-refresh":
            with server.lock:
                ready = server.offline and server.poll_verified and not server.replayed
                server.sync_on_refresh = ready
                server.poll_verified = False
            self.respond({"ready": ready}, 200 if ready else 409)
            return False
        if self.command == "GET" and self.path == "/__field/safety-result":
            with self.change_lock:
                reports = [e for e in server.log if e["kind"] in ("skip", "feedback")]
                checks = [e for e in server.log if e["kind"] == "step_card" and e["seq"] >= 4]
                ok = (len(reports) == 1 and reports[0]["kind"] == "skip"
                      and reports[0]["payload"] == {"v": 1, "for_card_seq": 4, "reason": "unsafe"}
                      and len(checks) == 2 and checks[-1]["payload"]["for_seq"] == reports[0]["seq"]
                      and all(e["payload"]["validation"].get("technician_stopped") for e in checks)
                      and "Is the fan running?" not in json.dumps(server.log))
            self.respond({"recorded": ok})
            return False
        if self.command == "GET" and self.path == "/__field/result":
            with server.lock:
                notes = [e for e in server.log if e["kind"] == "note"]
                ok = server.replayed and len(notes) == 1
            self.respond({"replayed": ok}, 200 if ok else 409)
            return False
        if self.path.startswith("/v1/"):
            gate = None
            with server.lock:
                if (server.offline and self.command == "GET" and self.path == "/v1/me"
                        and self.headers.get("Authorization") == "Bearer synthetic"):
                    if server.sync_on_refresh:
                        server.offline = False
                        server.sync_on_refresh = False
                    else:
                        gate = server.poll_gate
                        server.offline_poll.set()
                offline = server.offline
            if offline:
                # The manual request needs the same lock. Stop before the
                # app’s request timeout so a missing release fails the tour.
                if gate is not None and not gate.wait(timeout=28):
                    with server.lock:
                        if server.poll_gate is gate:
                            server.poll_gate = None
                self.close_connection = True
                return False
        return True

    def upgrade_job(self):
        unit = upgrade.existing if self.server.linked else None
        return dict(id=upgrade.work_id,assigned_to="tech",status="open",external_ref="WO-1064",
                    asset_id=unit["id"] if unit else None,asset=unit,version=2 if unit else 1,
                    opened_at="2026-07-01T13:00:00Z",reported_fault="Fan rattles",session=None,
                    fix_record_id=None,fix_record_ids=[])

    def first_check(self, session, log, step):
        # Only the newly started diagnosis waits. Existing visits have real history.
        session["step_count"] = log["step_count"] = 0
        self.server.first_check = (session, log, step)

    def stream_check(self, session, log, step):
        server = self.server
        if self.headers.get("Accept") != "text/event-stream" or self.headers.get("Last-Event-ID") != "1":
            return self.respond({}, 400)
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-cache, no-transform")
        self.end_headers()
        server.streaming.set()
        self.wfile.write(b'event: progress\ndata: {"stage":"searching_manual"}\n\n')
        self.wfile.flush()
        if not server.release_check.wait(timeout=40):
            return
        with server.lock:
            if log["step_count"] == 0:
                log["events"].append(step)
                session["step_count"] = log["step_count"] = 1
        # The notification is stale. The app must refetch the durable step.
        frame = dict(step["payload"]["card"], title="Outdated notification")
        self.wfile.write(("id: 2\nevent: card\ndata: " + json.dumps(frame) + "\n\n").encode())
        self.wfile.flush()
        # A reader that waits for EOF cannot refresh while the connection is open.
        if not server.refreshed.wait(timeout=35):
            server.refresh_missed.set()

    def do_GET(self):
        if self.headers.get("Authorization") == "Bearer synthetic":
            if self.server.first_check:
                session, log, step = self.server.first_check
                path = "/v1/sessions/" + session["id"]
                if self.path == path + "/stream":
                    return self.stream_check(session, log, step)
                if self.path == path and log["step_count"]:
                    if self.server.refresh_missed.is_set():
                        return self.respond({}, 504)
                    self.server.refreshed.set()
            if self.path == "/v1/jobs?assigned=me&view=day&include=details&limit=50":
                self.server.checking_day.set()
                self.held_read = self.server.day_ready
            if self.path == "/v1/jobs/" + JOB:
                if self.server.checking_day.is_set() and not self.server.day_ready.is_set():
                    self.server.opened_saved.set()
                self.server.checking_job.set()
                self.held_read = self.server.job_ready
            if self.path == "/v1/me":
                self.server.checking.set()
                if not self.server.account_ready.wait(timeout=25):
                    return self.respond({}, 503)
                if self.server.retired:
                    return self.respond({"code":"upgrade_required"}, 426)
            if self.path == "/v1/jobs/"+upgrade.work_id:
                return self.respond(self.upgrade_job())
            if self.path == "/v1/assets/"+upgrade.existing["id"]:
                return self.respond(upgrade.existing)
        return super().do_GET()

    def link_unit(self, row):
        key = row.get("id")
        server = self.server
        with server.lock:
            if (not key or key != row.get("idempotency_key") or key in
                    (upgrade.create_id,upgrade.link_id,upgrade.close_id) or
                    row.get("method") != "PATCH" or row.get("path") != "/v1/jobs/"+upgrade.work_id or
                    row.get("if_match") != '"1"' or row.get("body") != {"asset_id":upgrade.existing["id"]} or
                    server.linked and server.linked != row):
                return self.respond({},422)
            server.linked = row
            return self.respond(dict(results=[dict(id=key,status=200,body=self.upgrade_job())]))

    def do_POST(self):
        if self.path != "/v1/uploads":
            return super().do_POST()
        if self.headers.get("Authorization") != "Bearer synthetic":
            return self.respond({}, 401)
        body = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))))
        if body != dict(kind="photo", content_type="image/jpeg", bytes=upgrade.source_photo.stat().st_size):
            return self.respond({}, 422)
        with self.server.lock:
            if self.server.photo_slot:
                return self.respond({}, 409)
            self.server.photo_slot = True
        url = f"http://127.0.0.1:{self.server.server_port}/__field/photo"
        return self.respond(dict(key="preview/renewed.jpg", put_url=url,
                                 required_headers={"Content-Type":"image/jpeg"}), 201)

    def do_PUT(self):
        if self.path != "/__field/photo" or not self.server.photo_slot or self.headers.get("Authorization"):
            return self.respond({}, 403)
        image = upgrade.source_photo.read_bytes()
        if (int(self.headers.get("Content-Length", 0)) != len(image)
                or self.headers.get("Content-Type") != "image/jpeg" or self.rfile.read(len(image)) != image):
            return self.respond({}, 422)
        with self.server.lock:
            if self.server.uploaded:
                return self.respond({}, 409)
            self.server.uploaded = True
        return self.respond({})

    def commit_photo(self, row):
        server = self.server
        with server.lock:
            if (not server.uploaded or row.get("id") != upgrade.photo_id
                    or row.get("method") != "POST" or row.get("resource_id") != VISIT
                    or row.get("path") != f"/v1/sessions/{VISIT}/events"
                    or row.get("body") != upgrade.photo_body("preview/renewed.jpg")):
                return self.respond(dict(results=[dict(id=row.get("id"),status=422)]))
            if server.photo_event is None:
                server.photo_event = dict(row["body"], seq=len(server.log)+1, actor="tech",
                                          actor_user_id="tech", created_at="2026-07-01T12:25:00Z")
                server.log.append(server.photo_event)
            item = dict(id=upgrade.photo_id,status=201,body=dict(session=visit,event=server.photo_event))
        return self.respond(dict(results=[item]))

    def remove_device(self, row):
        with self.server.lock:
            if not self.server.rate_limited:
                self.server.rate_limited = True
                self.send_response(429)
                self.send_header("Retry-After", "5")
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
            self.devices().remove(row)
            # Lose the acknowledgement after committing the removal.
            self.close_connection = True

    def sync(self, body):
        mutations = body.get("mutations", [])
        if any(row.get("resource_id") == upgrade.work_id for row in mutations):
            if len(mutations) != 1:
                return self.respond({},422)
            return self.link_unit(mutations[0])
        if len(mutations) == 1 and mutations[0]["body"].get("kind") == "photo":
            return self.commit_photo(mutations[0])
        if len(mutations) != 1 or mutations[0]["body"].get("kind") != "note":
            return super().sync(body)
        row = mutations[0]
        sent = row["body"]
        server = self.server
        with server.lock:
            if server.original is None:
                if (row.get("method") != "POST" or row.get("path") != f"/v1/sessions/{VISIT}/events"
                        or row.get("resource_id") != VISIT or row["id"] != row["idempotency_key"]
                        or UUID(row["id"]).version != 7 or UUID(sent["id"]).version != 7
                        or not sent.get("client_created_at")
                        or sent.get("payload") != {"text": "Vent checked", "v": 1}):
                    return self.respond({}, 422)
                note = dict(sent, seq=len(server.log)+1, actor="tech", actor_user_id="tech",
                            created_at="2026-07-01T12:15:00Z")
                server.log.append(note)
                server.original = row
                server.receipt = dict(id=row["id"], status=201, body=dict(session=visit, event=note))
                # The server committed the note, but the radio dropped before
                # the client could read its response. Remain offline across launch.
                server.offline = True
                self.close_connection = True
                return
            if row != server.original:
                return self.respond({}, 409)
            server.replayed = True
            return self.respond(dict(results=[server.receipt]))


if __name__ == "__main__":
    DeviceServer(("127.0.0.1", 8787), DeviceHandler).serve_forever()
