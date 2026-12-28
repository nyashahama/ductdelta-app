"""Check a lost sync acknowledgement on the synthetic device server."""
import copy
import json
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from http.client import HTTPConnection, IncompleteRead, RemoteDisconnected
from threading import Event, Thread
from unittest.mock import patch

import fixture
import upgrade
from device_fixture import JOB, VISIT, DeviceServer, DeviceHandler


class LostReplyTests(unittest.TestCase):
    def setUp(self):
        class Quiet(DeviceHandler):
            def log_message(self, *args):
                pass

        self.server = DeviceServer(("127.0.0.1", 0), Quiet, log=[])
        thread = Thread(target=self.server.serve_forever, args=(0.01,))
        thread.start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(thread.join)
        self.addCleanup(self.server.shutdown)
        key = "0199d809-a273-7d9d-84f7-110e64672982"
        self.row = dict(id=key, idempotency_key=key, resource_id=VISIT,
                        path=f"/v1/sessions/{VISIT}/events", method="POST",
                        body=dict(id="0199d809-a272-73ec-8f1a-e33ef44f5147", kind="note",
                                  payload=dict(text="Vent checked", v=1), client_created_at="2026-07-01T12:15:00Z"))

    def call(self, path, row=None, token="synthetic"):
        with closing(HTTPConnection(*self.server.server_address, timeout=3)) as connection:
            if row is None:
                connection.request("GET",path,headers={"Authorization": "Bearer " + token})
            else:
                connection.request("POST",path,json.dumps({"mutations":[row]}),
                                   {"Authorization":"Bearer " + token,"Content-Type":"application/json"})
            response = connection.getresponse()
            return response.status, json.load(response)

    def test_a_lead_receipt_waits_for_a_live_recheck_of_the_visit(self):
        path = f"/sessions/{VISIT}/help"
        job = "/v1/jobs/"+JOB
        check, acknowledge, reply = ["/__field/"+p for p in ("await-reply", "acknowledge", "answer")]
        def state():
            return self.call("/v1"+path)[1]["requests"][0]
        with patch.object(fixture, "routes", copy.deepcopy(fixture.routes)):
            self.assertEqual(self.call(check)[0], 409)
            self.assertEqual(self.call(acknowledge)[0], 409)
            self.assertEqual(self.call(reply)[0], 409)
            body = dict(id=fixture.record_id(985), recipient_id="lead", question="Review panel access")
            with closing(HTTPConnection(*self.server.server_address, timeout=3)) as conn:
                conn.request("POST", "/v1"+path, json.dumps(body),
                             {"Authorization":"Bearer synthetic", "Content-Type":"application/json"})
                self.assertEqual(conn.getresponse().status, 201)
            self.assertEqual(state()["status"], "sent")
            self.assertEqual(self.call("/__field/hold-job")[0], 200)
            self.assertEqual(self.call(job, token="other")[0], 401)
            self.assertEqual(self.call(acknowledge)[0], 409)
            with ThreadPoolExecutor(max_workers=1) as pool:
                future = pool.submit(self.call, job)
                try:
                    self.assertEqual(self.call(check), (200, {"checking": True}))
                    self.assertFalse(future.done())
                    self.assertEqual(state()["status"], "sent")
                    self.assertEqual(self.call(acknowledge), (200, {"acknowledged": True}))
                    self.assertEqual(future.result()[0], 200)
                finally:
                    self.server.job_ready.set()
            self.assertEqual(state()["status"], "acknowledged")
            self.assertEqual(self.call(reply), (200, {"answered": True}))
            self.assertEqual(state()["status"], "answered")
            self.assertEqual(state()["reply"], "Call me to review the panel.")
            self.assertEqual(self.call(acknowledge)[0], 409)
            self.assertEqual(self.call(reply)[0], 409)

    def test_only_one_stop_crosses_the_offline_boundary(self):
        routes, log = copy.deepcopy((fixture.routes, fixture.events))
        result = "/__field/safety-result"
        with patch.object(fixture, "routes", routes), patch.object(fixture, "events", log):
            self.server.log = log
            key = fixture.record_id(978)
            reading = dict(self.row, id=key, idempotency_key=key, body=dict(self.row["body"], id=fixture.record_id(979),
                           kind="reading", payload=dict(v=1, for_card_seq=2, quantity=dict(value=54, unit="degF"))))
            self.assertEqual(self.call("/v1/sync", reading)[1]["results"][0]["status"], 201)
            skip = dict(self.row, body=dict(self.row["body"], kind="skip",
                        payload=dict(v=1, for_card_seq=4, reason="unsafe")))
            self.assertEqual(self.call("/__field/disconnect"), (200, {"connected": False}))
            with self.assertRaises(RemoteDisconnected):
                self.call("/v1/sync", skip)
            self.assertEqual(self.call(result), (200, {"recorded": False}))
            self.assertEqual(self.call("/__field/reconnect"), (200, {"connected": True}))
            self.assertEqual(self.call("/v1/sync", skip, token="other")[0], 401)
            self.assertEqual(self.call(result), (200, {"recorded": False}))
            receipt = self.call("/v1/sync", skip)
            self.assertEqual(receipt[1]["results"][0]["status"], 201)
            self.assertEqual(self.call("/v1/sync", skip), receipt)
            self.assertEqual(self.call(result), (200, {"recorded": True}))
            log.append(log[-2])
            self.assertEqual(self.call(result), (200, {"recorded": False}))

    def test_first_check_requires_a_live_cursor_and_a_refresh(self):
        routes, jobs = copy.deepcopy((fixture.routes, fixture.jobs))
        session = "0199d809-a273-7d9d-84f7-110e64672021"
        path = "/v1/sessions/" + session
        headers = {"Authorization": "Bearer synthetic", "Content-Type": "application/json"}
        data = dict(id=session, job_id=fixture.WORK_IDS[0], expected_asset_id=fixture.UNIT_IDS[0],
                    symptom="Freezer temperature rising", source="typed")
        def connect():
            return closing(HTTPConnection(*self.server.server_address, timeout=3))
        with patch.object(fixture, "routes", routes), patch.object(fixture, "jobs", jobs):
            with connect() as client:
                client.request("POST", "/v1/sessions", json.dumps(data), headers)
                response = client.getresponse()
                self.assertEqual(response.status, 201)
                self.assertEqual(json.load(response)["session"]["step_count"], 0)
            self.assertEqual(self.call(path + "/stream", token="elsewhere")[0], 401)
            self.assertEqual(self.call("/__field/release-check")[0], 409)
            headers.update({"Accept": "text/event-stream", "Last-Event-ID": "0"})
            with connect() as client:
                client.request("GET", path + "/stream", headers=headers)
                self.assertEqual(client.getresponse().status, 400)
            headers["Last-Event-ID"] = "1"
            with connect() as client:
                client.request("GET", path + "/stream", headers=headers)
                response = client.getresponse()
                self.assertEqual(response.getheader("Content-Type"), "text/event-stream")
                self.assertEqual(response.readline(), b"event: progress\n")
                self.assertEqual(json.loads(response.readline()[5:]), {"stage": "searching_manual"})
                self.assertEqual(response.readline(), b"\n")
                self.assertEqual([e["kind"] for e in self.call(path)[1]["events"]], ["symptom"])
                self.assertEqual(self.call("/__field/release-check"), (200, {"streaming": True}))
                self.assertEqual(response.readline(), b"id: 2\n")
                self.assertEqual(response.readline(), b"event: card\n")
                frame = json.loads(response.readline()[5:])
                self.assertEqual(response.readline(), b"\n")
                visit = self.call(path)[1]
                self.assertEqual(visit["step_count"], 1)
                step = visit["events"][1]["payload"]["card"]
                self.assertEqual(step["title"], "Is the freezer display lit?")
                self.assertNotEqual(frame["title"], step["title"])
                self.assertEqual(response.read(), b"")
            self.server.refresh_missed.set()
            self.assertEqual(self.call(path)[0], 504)

    def test_hold_only_the_signed_in_profile_during_startup_review(self):
        self.assertEqual(self.call("/__field/hold-account")[0], 200)
        self.assertEqual(self.call("/v1/me", token="wrong")[0], 401)
        result = []
        pending = Thread(target=lambda:result.append(self.call("/v1/me")[0]))
        pending.start()
        try:
            self.assertTrue(self.server.checking.wait(timeout=2))
            self.assertEqual(result, [])
        finally:
            self.assertEqual(self.call("/__field/resume-account")[0], 200)
            pending.join(timeout=3)
        self.assertEqual(result, [200])

    def test_slow_day_and_job_do_not_finish_until_released(self):
        day = "/v1/jobs?assigned=me&view=day&include=details&limit=50"
        for name, path, gate in (("day", day, self.server.day_ready),
                                 ("job", "/v1/jobs/" + JOB, self.server.job_ready)):
            expected = self.call(path)
            self.call("/__field/hold-" + name)
            self.assertEqual(self.call(path, token="wrong")[0], 401)
            with patch.object(gate, "wait", side_effect=[False, False, False, True]) as pause:
                with closing(HTTPConnection(*self.server.server_address, timeout=3)) as client:
                    client.request("GET", path, headers={"Authorization": "Bearer synthetic"})
                    response = client.getresponse()
                    self.assertEqual(response.read(3), b"   ")
                    self.assertEqual((response.status, json.load(response)), expected)
                self.assertEqual(pause.call_count, 4)
                self.assertTrue(all(0 < call.kwargs["timeout"] < 35 for call in pause.call_args_list))
            self.call("/__field/resume-" + name)

    def test_lost_controller_never_delivers_a_held_job(self):
        self.call("/__field/hold-job")
        with patch.object(self.server.job_ready, "wait", return_value=False) as pause:
            with self.assertRaises(IncompleteRead):
                self.call("/v1/jobs/" + JOB)
            self.assertGreaterEqual(sum(c.kwargs["timeout"] for c in pause.call_args_list), 90)
        self.assertTrue(self.server.job_ready.is_set())

    def test_hold_the_personal_day_while_opening_an_authorized_job(self):
        path = "/v1/jobs?assigned=me&view=day&include=details&limit=50"
        self.assertEqual(self.call("/__field/hold-day")[0], 200)
        self.assertEqual(self.call(path, token="wrong")[0], 401)
        result = []
        pending = Thread(target=lambda: result.append(self.call(path)[0]))
        pending.start()
        try:
            self.assertTrue(self.server.checking_day.wait(timeout=2))
            self.assertEqual(self.call("/v1/me")[0], 200)
            self.assertEqual(self.call("/v1/jobs/" + JOB)[0], 200)
            self.assertEqual(result, [])
        finally:
            status, receipt = self.call("/__field/resume-day")
            pending.join(timeout=3)
        self.assertEqual((status, receipt), (200, {"ready": True, "opened": True}))
        self.assertEqual(result, [200])

    def test_hold_only_the_signed_in_job_during_detail_preview(self):
        path = "/v1/jobs/" + JOB
        self.assertEqual(self.call("/__field/hold-job"), (200, {"ready": False, "requested": False}))
        self.assertEqual(self.call(path, token="wrong")[0], 401)
        self.assertFalse(self.server.checking_job.is_set())
        result = []
        pending = Thread(target=lambda: result.append(self.call(path)[0]))
        pending.start()
        try:
            self.assertTrue(self.server.checking_job.wait(timeout=2))
            self.assertEqual(self.call("/v1/jobs/" + upgrade.work_id)[0], 200)
            self.assertEqual(self.call("/v1/me")[0], 200)
            self.assertEqual(result, [])
        finally:
            status, receipt = self.call("/__field/resume-job")
            pending.join(timeout=3)
        self.assertEqual((status, receipt), (200, {"ready": True, "requested": True}))
        self.assertEqual(result, [200])

    def test_retirement_persists_through_reconnection_until_restored(self):
        self.assertEqual(self.call("/v1/me")[0], 200)
        self.assertEqual(self.call("/__field/retire")[0], 200)
        self.assertEqual(self.call("/v1/me", token="wrong")[0], 401)
        self.assertEqual(self.call("/v1/me"), (426, {"code":"upgrade_required"}))
        self.assertEqual(self.call("/__field/disconnect")[0], 200)
        with self.assertRaises(RemoteDisconnected):
            self.call("/v1/me")
        self.assertEqual(self.call("/__field/reconnect")[0], 200)
        self.assertEqual(self.call("/v1/me")[0], 426)
        self.assertEqual(self.call("/__field/support")[0], 200)
        self.assertEqual(self.call("/v1/me")[0], 200)

    def test_matching_equipment_accepts_only_the_reviewed_patch(self):
        job = "/v1/jobs/" + upgrade.work_id
        self.assertEqual(self.call(job,token="wrong")[0],401)
        self.assertIsNone(self.call(job)[1]["asset_id"])
        unit = upgrade.existing["id"]
        self.assertEqual(self.call("/v1/assets/"+unit)[1],upgrade.existing)
        key = "0199d809-a273-7d9d-84f7-110e64672951"
        row = dict(id=key,idempotency_key=key,method="PATCH",path=job,if_match='"1"',
                   resource_id=upgrade.work_id,body=dict(asset_id=unit))
        for change in (dict(if_match='"2"'),dict(body=dict(asset_id=upgrade.entered["id"])),
                       dict(method="POST",path=job+"/close"),dict(id=upgrade.link_id,idempotency_key=upgrade.link_id)):
            self.assertEqual(self.call("/v1/sync",dict(row,**change))[0],422)
        result = self.call("/v1/sync",row)
        self.assertEqual(result[0],200)
        self.assertEqual(self.call("/v1/sync",row),result)
        linked = self.call(job)[1]
        self.assertEqual(linked["asset"],upgrade.existing)
        self.assertEqual(linked["version"],2)
        self.assertFalse(linked["fix_record_ids"])

    def test_replacement_upload_keeps_exact_photo_and_event(self):
        image = upgrade.source_photo.read_bytes()
        post = json.dumps(dict(bytes=len(image), kind="photo", content_type="image/jpeg"))
        def request(method, path, data, **headers):
            with closing(HTTPConnection(*self.server.server_address, timeout=5)) as conn:
                conn.request(method, path, data, headers=headers)
                response = conn.getresponse()
                return response.status, json.load(response)
        token = {"Authorization":"Bearer synthetic"}
        self.assertEqual(request("POST","/v1/uploads",post)[0],401)
        status, slot = request("POST","/v1/uploads",post,**token)
        self.assertEqual(status,201)
        path = "/__field/photo"
        self.assertTrue(slot["put_url"].endswith(path))
        self.assertEqual(request("PUT",path,image,**token)[0],403)
        self.assertEqual(request("PUT",path,image[:-1],**slot["required_headers"])[0],422)
        self.assertEqual(request("PUT",path,image,**slot["required_headers"])[0],200)
        self.assertEqual(request("PUT",path,image,**slot["required_headers"])[0],409)
        sent = dict(path=self.row["path"], method="POST", resource_id=VISIT,
                    id=upgrade.photo_id, body=upgrade.photo_body(slot["key"]))
        wrong = dict(sent, id=self.row["id"])
        self.assertEqual(self.call("/v1/sync",wrong)[1]["results"][0]["status"],422)
        receipt = self.call("/v1/sync",sent)[1]
        self.assertEqual(receipt["results"][0]["status"],201)
        self.assertEqual(self.call("/v1/sync",sent)[1],receipt)
        self.assertEqual(len(self.server.log),1)
        self.assertEqual(self.server.log[0]["payload"],sent["body"]["payload"])

    def remove(self, device, token="synthetic"):
        with closing(HTTPConnection(*self.server.server_address, timeout=3)) as connection:
            connection.request("DELETE", "/v1/auth/sessions/" + device,
                               headers={"Authorization": "Bearer " + token})
            response = connection.getresponse()
            return response.status, response.getheader("Retry-After")

    def test_only_one_other_session_disappears_after_rate_limit_and_lost_reply(self):
        path = "/v1/auth/sessions"
        before = self.call(path)[1]["items"]
        current, other, twin = [row["id"] for row in before]
        self.assertEqual(self.remove(other, "other")[0], 401)
        self.assertEqual(self.remove(current)[0], 403)
        self.assertEqual(self.remove(other), (429, "5"))
        self.assertEqual(self.call(path)[1]["items"], before)
        with self.assertRaises(RemoteDisconnected):
            self.remove(other)
        self.assertEqual([row["id"] for row in self.call(path)[1]["items"]], [current,twin])
        self.assertEqual(self.remove(other)[0], 404)

    def test_a_stalled_poll_does_not_unlock_sync_or_block_a_manual_read(self):
        hold = "/__field/hold-offline-poll"
        release = "/__field/resume-offline-poll"
        self.assertEqual(self.call(hold)[0], 409)
        with self.assertRaises(RemoteDisconnected):
            self.call("/v1/sync", self.row)
        self.assertEqual(self.call(release)[0], 409)
        waiting = Event()
        poll = self.server.offline_poll
        original = poll.wait

        def observe(timeout):
            waiting.set()
            return original(timeout)

        with patch.object(poll, "wait", side_effect=observe), ThreadPoolExecutor() as pool:
            controller = pool.submit(self.call, hold)
            self.assertTrue(waiting.wait(2))
            with self.assertRaises(RemoteDisconnected):
                self.call("/v1/me", token="other")
            request = pool.submit(self.call, "/v1/me")
            self.assertEqual(controller.result(timeout=2), (200, {"held": True}))
            self.assertEqual(self.call("/__field/sync-on-refresh")[0], 409)
            self.assertEqual(self.call(hold)[0], 409)
            with self.assertRaises(RemoteDisconnected):
                self.call("/v1/pages/3")
            self.assertFalse(request.done())
            self.assertEqual(self.call(release), (200, {"held": True}))
            with self.assertRaises(RemoteDisconnected):
                request.result(timeout=2)
        self.assertEqual(self.call(release)[0], 409)
        self.assertTrue(self.server.offline)
        self.assertEqual(self.call("/__field/sync-on-refresh")[0], 409)

    def test_a_stalled_poll_cannot_be_released_after_a_timeout(self):
        with self.assertRaises(RemoteDisconnected):
            self.call("/v1/sync", self.row)
        with patch.object(self.server.offline_poll, "wait", return_value=False):
            self.assertEqual(self.call("/__field/hold-offline-poll")[0], 504)
        self.assertEqual(self.call("/__field/resume-offline-poll")[0], 409)
        with self.assertRaises(RemoteDisconnected):
            self.call("/v1/me")

    def test_poll_timeout_does_not_reconnect_or_allow_early_replay(self):
        self.assertEqual(self.call("/__field/await-offline-poll")[0], 409)
        with self.assertRaises(RemoteDisconnected):
            self.call("/v1/sync", self.row)
        with patch.object(self.server.offline_poll, "wait", return_value=False):
            self.assertEqual(self.call("/__field/await-offline-poll")[0], 504)
        self.assertEqual(self.call("/__field/sync-on-refresh")[0], 409)
        with self.assertRaises(RemoteDisconnected):
            self.call("/v1/sync", self.row)
        self.assertEqual(self.call("/__field/result")[0], 409)

    def test_pending_note_cannot_win_the_race_with_the_sync_button(self):
        self.assertEqual(self.call("/__field/sync-on-refresh")[0], 409)
        with self.assertRaises(RemoteDisconnected):
            self.call("/v1/sync", self.row)
        self.assertEqual(self.call("/__field/sync-on-refresh")[0], 409)
        # The cold-start profile request is too early. Only the next poll counts.
        with self.assertRaises(RemoteDisconnected):
            self.call("/v1/me")
        poll = self.server.offline_poll

        watching = Event()
        wait = poll.wait

        def while_waiting(timeout):
            watching.set()
            return wait(timeout)

        with patch.object(poll, "wait", side_effect=while_waiting), ThreadPoolExecutor() as pool:
            check = pool.submit(self.call, "/__field/await-offline-poll")
            self.assertTrue(watching.wait(2))
            self.assertFalse(poll.is_set())
            for path, token in [("/v1/me", "other"), ("/v1/jobs", "synthetic")]:
                with self.assertRaises(RemoteDisconnected):
                    self.call(path, token=token)
                self.assertFalse(poll.is_set())
            with self.assertRaises(RemoteDisconnected):
                self.call("/v1/me")
            self.assertEqual(check.result(timeout=2), (200, {"checked": True}))
        self.assertTrue(self.server.offline)
        self.assertEqual(self.call("/__field/sync-on-refresh"), (200, {"ready": True}))
        for path, row, token in [
            ("/v1/sync", self.row, "synthetic"),
            ("/v1/me", None, "other"),
            ("/v1/jobs", None, "synthetic"),
            ("/v1/sync", self.row, "synthetic"),
        ]:
            with self.assertRaises(RemoteDisconnected):
                self.call(path, row, token)
        self.assertEqual(self.call("/__field/result")[0], 409)
        self.assertEqual(self.call("/v1/me")[0], 200)
        self.assertEqual(self.call("/v1/sync", self.row)[0], 200)
        self.assertEqual(self.call("/__field/result"), (200, {"replayed": True}))
        self.assertEqual(len(self.server.log), 1)
        self.assertEqual(self.call("/__field/disconnect")[0], 200)
        with self.assertRaises(RemoteDisconnected):
            self.call("/v1/me")

    def test_same_mutation_after_network_recovery_returns_the_original_note(self):
        self.assertEqual(self.call("/v1/sync",self.row,"unrecognized")[0],401)
        self.assertEqual(self.call("/__field/result")[0],409)
        with self.assertRaises(RemoteDisconnected):
            self.call("/v1/sync",self.row)
        self.assertEqual(len(self.server.log),1)
        with self.assertRaises(RemoteDisconnected):
            self.call("/v1/me")
        self.assertEqual(self.call("/__field/reconnect")[0],200)
        self.assertEqual(self.call("/__field/result")[0],409)
        changed = dict(self.row,body=dict(self.row["body"],payload=dict(text="Changed",v=1)))
        self.assertEqual(self.call("/v1/sync",changed)[0],409)
        status, receipt = self.call("/v1/sync",self.row)
        self.assertEqual(status,200)
        self.assertEqual(receipt["results"][0]["body"]["event"],self.server.log[0])
        self.assertEqual(self.call("/v1/sync",self.row),(status,receipt))
        self.assertEqual(len(self.server.log),1)
        self.assertEqual(self.call("/__field/result")[0],200)
