"""Loopback-only synthetic server for rendering checks. Never packaged in either client."""
import json
import os
import re
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Lock
from time import monotonic
from urllib.parse import parse_qs, urlsplit
from uuid import UUID

# Saved drafts and deep links validate the same UUID-shaped record IDs as
# production. Keep the numbers stable for UI selectors and the recorded API log.
def record_id(index):
    return f"0199d809-a273-7d9d-84f7-110e64672{index:03d}"


JOB, UNIT, VISIT, PRIOR, REPORT, ARCHIVE = [record_id(n) for n in range(1,7)]
WORK_IDS = [record_id(n) for n in (10, 11, 12)]
UNIT_IDS = [record_id(n) for n in (20, 21, 22)]

user = dict(id="tech", name="Alex Field", email="alex@example.test", role="tech", active=True, version=1)
profile = dict(user=user, tenant=dict(id="team", name="Brightline Mechanical", time_zone="America/Chicago",
                                     unit_system="imperial"), expires_at="2099-01-01T00:00:00Z")
asset = dict(id=UNIT, manufacturer_text="Aero", model_text="AR-48", serial="A1452",
             site_name="Civic Center", site_address="120 Market Street", equipment_model_id="model",
             site_id="site", site_version=1, has_manuals=True, version=1)
visit = dict(id=VISIT, job_id=JOB, status="active", created_at="2026-07-01T12:00:00Z")
order = dict(id=JOB, asset_id=UNIT, assigned_to="tech", reported_fault="No cooling in the west lobby",
             external_ref="WO-1042", status="in_progress", opened_at="2026-07-01T12:00:00Z", version=1)
details = dict(asset=asset, session=visit, fix_record_ids=[], fix_record_id=None)
jobs = [dict(order, details=details)]
for index, site in enumerate(["Grove Bakery", "Northside Medical Center", "Parkside Apartments"]):
    location = dict(asset, id=UNIT_IDS[index], serial=f"A{1850+index}", site_name=site, site_id=f"site{index}",
                    site_address=["32 Grove Street", "51 North Road", "4 Parkside Drive"][index])
    jobs.append(dict(order, id=WORK_IDS[index], asset_id=location["id"], external_ref=f"WO-{1050+index}", status="open",
                     reported_fault=["Freezer temperature rising", "Intermittent fan noise", "Water near the air handler"][index],
                     details=dict(details, session=None, asset=location)))
card = dict(kind="test", title="Check supply air temperature", instruction="Read the temperature shown on the display.",
            expected=dict(value=55, unit="degF", tolerance=3), safety=["Keep all equipment guards in place."],
            citations=[dict(source="page", id="page", verified=True, claim="Operating temperature range", label="AR-48 · Page 3")],
            hypotheses=[])
events = [dict(id="s", seq=1, kind="symptom", payload=dict(v=1, text=order["reported_fault"], photo_keys=["first","second"])),
          dict(id="c", seq=2, kind="step_card", payload=dict(v=1, step_number=1, for_seq=1, card=card,
               validation=dict(evidence_reviewed=True, unverified_claims=False, escalation=False)))]
book = dict(document_id="guide", document_title="AR-48 Service Manual", image_url="")
pages = [
    dict(book, id="intro", number=2, kind="other", warnings=[], text="AR-48 operating limits"),
    dict(book, id="page", number=3, kind="spec", warnings=["Follow the manufacturer’s safety procedures."],
         text="Supply air specifications"),
    dict(book, id="fault", number=4, kind="fault_table", warnings=["Check the unit model before using this table."],
         text="E7 indicates an outdoor fan overload."),
]
codes = [dict(id="e7", document_id="guide", document_title=book["document_title"], page_number=4, page_id="fault",
              code="E7", meaning="Outdoor fan overload", probable_causes=["Fan obstruction"])]
sites = [dict(id="0199d809-a273-7d9d-84f7-110e64672000", name="Grove Bakery", address="32 Grove Street", version=1),
         dict(id="0199d809-a273-7d9d-84f7-110e64672001", name="Grove Bakery", address="84 Willow Lane", version=1)]

prior = dict(order,id=PRIOR,external_ref="WO-0970",status="closed",
             opened_at="2026-04-16T13:30:00Z",closed_at="2026-04-16T14:15:00Z",
             reported_fault="Poor cooling in the lobby",
             details=dict(details,session=None,fix_record_id=REPORT,fix_record_ids=[REPORT]))

routes = {
    f"/jobs/{PRIOR}": dict(prior, **prior["details"]),
    "/me": profile,
    "/jobs": dict(items=jobs),
    f"/jobs/{JOB}": dict(order, **details),
    **{"/jobs/" + job["id"]: dict(job, **job["details"]) for job in jobs[1:]},
    **{"/jobs/" + job["id"] + "/follow-up": dict(job=job, pending=None, owners=[user]) for job in jobs[1:]},
    f"/jobs/{JOB}/follow-up": dict(job=order, pending=None, owners=[user]),
    f"/sessions/{VISIT}": dict(visit, events=events),
    f"/sessions/{VISIT}/help": dict(active=True, recipients=[dict(id="lead", name="Jo Field",role="lead")],requests=[]),
    f"/assets/{UNIT}": dict(asset, nameplate_photo_key="plate", refrigerant="R-410A", voltage="208–230 V", history=[
        dict(job_id=PRIOR, status="closed", opened_at="2026-04-16T13:30:00Z",
             reported_fault="Poor cooling in the lobby", root_cause="Restricted airflow", fix_record_id=REPORT)]),
    f"/sessions/{ARCHIVE}": dict(id=ARCHIVE, job_id=PRIOR, status="closed", step_count=3, equipment_at_start=asset,
        events=[dict(events[0], created_at="2026-04-16T13:32:00Z", payload=dict(v=1, text="Poor cooling in the lobby")),
                dict(events[1], created_at="2026-04-16T13:33:00Z"),
                dict(id="before", seq=3, kind="reading", created_at="2026-04-16T13:38:00Z", payload=dict(v=1,
                     for_card_seq=2, quantity=dict(unit="degF", value=72), confirmed_out_of_range=False)),
                dict(id="cause", seq=4, kind="step_card", created_at="2026-04-16T13:39:00Z", payload=dict(
                     v=1, step_number=2, for_seq=3, validation=events[1]["payload"]["validation"],
                     card=dict(kind="conclude", title="Check the cooling mode", instruction="Review the reported setting.",
                               citations=[dict(source="page", id="intro", verified=True, claim="Operating limits")],
                               conclusion=dict(cause="Incorrect mode", action="Confirm schedule", confidence=0.6)))),
                dict(id="reason", seq=5, kind="conclusion_rejected", created_at="2026-04-16T13:40:00Z",
                     payload=dict(v=1, card_seq=4, reason="RTU_2 is set to COOL.")),
                dict(id="code", seq=6, kind="step_card", created_at="2026-04-16T13:41:00Z", payload=dict(
                     v=1, step_number=3, for_seq=5, validation=events[1]["payload"]["validation"],
                     card=dict(kind="ask", title="Is a code visible?", instruction="Read the display.",
                               choices=["Yes", "No"], citations=[]))),
                dict(id="skip", seq=7, kind="skip", created_at="2026-04-16T13:43:00Z",
                     payload=dict(v=1, for_card_seq=6, reason="no_access", note="Locked door to PANEL_A."))]),
    f"/fix-records/{REPORT}": dict(id=REPORT, job_id=PRIOR, asset_id=UNIT, session_id=ARCHIVE, version=1, current_for_job=True,
        confirmed_at="2026-04-16T14:15:00Z", confirmed_by="tech", editable_until="2099-01-01T00:00:00Z",
        root_cause="Restricted airflow", symptom="Poor cooling in the lobby", action="Replaced the return air filter.",
        service_result="restored", parts_used=[dict(part_number="FL-12", quantity=1)],
        notes="Repair check (step 1, ref 2): 72 °F before, 54 °F after.\nVerification: Airflow and cooling restored",
        fsm_summary="Unit: Aero AR-48 (S/N A1452)\nSymptom: Poor cooling in the lobby\nAction taken: Replaced filter"),
    "/documents": dict(items=[dict(id="guide",status="ready")]),
    "/library/contact": dict(name="Sam",role="lead"),
    "/library/prefetch": dict(equipment_model_id="model", pages=pages, parts=[], fault_codes=codes),
    "/equipment-models": dict(items=[dict(id="model", manufacturer="Aero", family="AR-48", kind="rooftop")]),
    **{"/library/pages/"+page["id"]: page for page in pages},
}


# Exercise the real protected download, decode and zoom paths with licensed site artwork.
photos = Path(__file__).resolve().parents[2] / "site" / "src" / "assets" / "photos"
pictures = {
    f"/sessions/{VISIT}/events/s/photos/1": photos / "panel-test.jpg",
    f"/sessions/{VISIT}/events/s/photos/2": photos / "condenser-rows.jpg",
    f"/assets/{UNIT}/nameplate": photos / "panel-test.jpg",
}


def valid_report_patch(body):
    fields = {"root_cause", "action", "notes", "service_result", "parts_used", "fault_codes", "refrigerant"}
    if not isinstance(body, dict) or not body or not body.keys() <= fields:
        return False

    def text(value, limit):
        return isinstance(value, str) and "\0" not in value and len(value) <= limit

    def amount(value, limit):
        return type(value) in (int, float) and 0 <= value <= limit and round(value, 2) == value

    for name, limit in (("root_cause", 2000), ("action", 4000)):
        if name in body and (not text(body[name], limit) or not body[name].strip()):
            return False
    if body.get("notes") is not None and not text(body["notes"], 4000):
        return False
    if "service_result" in body and body["service_result"] not in ("restored", "unverified"):
        return False
    for name, limit in (("parts_used", 30), ("fault_codes", 20), ("refrigerant", 5)):
        if name in body and (not isinstance(body[name], list) or len(body[name]) > limit):
            return False
    for part in body.get("parts_used", []):
        if not isinstance(part, dict) or not part.keys() <= {"part_number", "description", "quantity"}:
            return False
        if not text(part.get("part_number"), 60) or not part["part_number"].strip():
            return False
        if part.get("description") is not None and not text(part["description"], 200):
            return False
        if not amount(part.get("quantity"), 99_999_999.99) or not part["quantity"]:
            return False
    for gas in body.get("refrigerant", []):
        if not isinstance(gas, dict) or gas.keys() != {"refrigerant", "charged_lb", "recovered_lb"}:
            return False
        if not text(gas["refrigerant"], 20) or not re.fullmatch("R-?[0-9A-Z]+", gas["refrigerant"]):
            return False
        if not all(amount(gas[k], 999_999.99) for k in ("charged_lb", "recovered_lb")):
            return False
        if not (gas["charged_lb"] or gas["recovered_lb"]):
            return False
    return all(text(code, 40) for code in body.get("fault_codes", []))


class ReportEdits:
    def __init__(self):
        self.current = routes[f"/fix-records/{REPORT}"]
        self.receipts = {}
        self.office_edited = False
        self.lock = Lock()

    def advance(self, patch):
        # Keep earlier receipts intact after the next edit.
        report = dict(self.current, **patch, version=self.current["version"] + 1)
        unit = f"{asset['manufacturer_text']} {asset['model_text']} (S/N {asset['serial']})"
        report["fsm_summary"] = (f"Unit: {unit}\nSymptom: {report['symptom']}\n"
                                 f"Root cause: {report['root_cause']}\nAction taken: {report['action']}")
        self.current = report

    def apply(self, key, match, body):
        with self.lock:
            if key in self.receipts:
                previous_match, patch, receipt = self.receipts[key]
                if (match, body) != (previous_match, patch):
                    return dict(code="idempotency_mismatch", status=409), 409
                return receipt, 200
            # The device walkthrough can force one competing office save.
            if match == self.current["version"] and not self.office_edited and "conflict" in body.get("root_cause", "").casefold():
                self.office_edited = True
                self.advance(dict(action="Office checked the replacement filter."))
            if match != self.current["version"]:
                return dict(code="version_mismatch", status=412, current=self.current), 412
            self.advance(body)
            self.receipts[key] = (match, body, self.current)
            return self.current, 200


class Handler(BaseHTTPRequestHandler):
    report = ReportEdits()

    def respond(self, obj, status=200):
        data = json.dumps(obj).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def devices(self):
        if not hasattr(self.server, "devices"):
            self.server.devices = [
                dict(id="0199d809-a273-7d9d-84f7-110e64671983", current=True, kind="bearer",
                     user_agent=self.headers.get("User-Agent"), created_at="2026-07-01T12:03:32Z",
                     last_seen_at="2026-07-01T12:12:00Z"),
                *[dict(id=f"0199d809-a273-7d9d-84f7-110e646719{seconds}", current=False, kind="cookie",
                       user_agent="Windows Chrome/140.0 Safari/537", created_at=f"2026-07-01T12:01:{seconds}Z",
                       last_seen_at=f"2026-07-01T12:11:{seconds}Z") for seconds in ("39","09")]
            ]
        return self.server.devices

    def do_DELETE(self):
        if self.headers.get("Authorization") != "Bearer synthetic":
            return self.respond({}, 401)
        for row in self.devices():
            if self.path == "/v1/auth/sessions/" + row["id"]:
                if row["current"]:
                    return self.respond({}, 403)
                return self.remove_device(row)
        self.respond({}, 404)

    def remove_device(self, row):
        self.devices().remove(row)
        self.send_response(204)
        self.end_headers()

    def do_GET(self):
        path = urlsplit(self.path).path.removeprefix("/v1")
        if self.headers.get("Authorization") != "Bearer synthetic":
            return self.respond({}, 401)
        if path == f"/sessions/{VISIT}/help":
            with self.change_lock:
                history = self.sample_history()
            return self.respond(history)
        if path == "/auth/sessions":
            return self.respond(dict(items=self.devices()))
        if path == f"/fix-records/{REPORT}":
            return self.respond(self.report.current)
        if path == f"/assets/{UNIT}":
            unit = routes[path]
            report = self.report.current
            history = [dict(row, root_cause=report["root_cause"]) if row.get("fix_record_id") == report["id"] else row
                       for row in unit["history"]]
            return self.respond(dict(unit, history=history))
        if path in pictures:
            data = pictures[path].read_bytes()
            self.send_response(200)
            self.send_header("Content-Type", "image/jpeg")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return
        if path == "/sites":
            term = parse_qs(urlsplit(self.path).query).get("q", [""])[0].casefold()
            return self.respond(dict(items=[row for row in sites if term in row["address"].casefold()
                                           or term in row["name"].casefold()]))
        if path == "/jobs":
            params = parse_qs(urlsplit(self.path).query)
            term = params.get("q", [""])[0].casefold()
            def match(job):
                unit = job["details"]["asset"]
                labels = [job["reported_fault"],job["external_ref"],unit["site_name"],unit["site_address"],
                          unit["serial"],unit["manufacturer_text"] + " " + unit["model_text"]]
                return any(term in value.casefold() for value in labels)
            pool = [prior] if params.get("view") == ["history"] else jobs
            return self.respond(dict(items=[job for job in pool if match(job)]))
        if path == "/library/search":
            params = parse_qs(urlsplit(self.path).query)
            model = params.get("equipment_model_id", [None])[0]
            matches = codes if params.get("q", [""])[0].upper() == "E7" else []
            return self.respond(dict(equipment_model_id=model, fault_codes=matches, hits=[], parts=[]))
        if path in routes:
            return self.respond(routes[path])
        self.respond({}, 404)

    def do_PATCH(self):
        if self.headers.get("Authorization") != "Bearer synthetic":
            return self.respond({}, 401)
        if self.path != f"/v1/fix-records/{REPORT}":
            return self.respond({}, 404)
        try:
            raw_key = self.headers.get("Idempotency-Key", "")
            key = UUID(raw_key)
            match = self.headers.get("If-Match", "")
            size = int(self.headers.get("Content-Length", 0))
            if key.version != 7 or str(key) != raw_key.lower() or not re.fullmatch('"[1-9][0-9]{0,18}"', match):
                return self.respond({}, 400)
            if not 0 < size <= 128 * 1024:
                return self.respond({}, 400)
            body = json.loads(self.rfile.read(size))
        except ValueError:
            return self.respond({}, 400)
        if not valid_report_patch(body):
            return self.respond(dict(code="validation", status=422), 422)
        if os.getenv("TEST_REPORT_RETRY") != "1":
            return self.respond(*self.report.apply(key, int(match[1:-1]), body))
        # This diagnostic only runs with the local fixture. Validate the
        # entire action, but do not modify the stored synthetic report.
        self.send_response(429)
        requested = Path("retry-preview").read_text().strip()
        assert requested in ("123", "103", "16", "125", "102")
        self.send_header("Retry-After", requested)
        self.send_header("Content-Type", "application/json")
        body = b'{"code":"rate_limited","status":429}'
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def first_check(self, session, log, step):
        # A local preview can start without a separate walkthrough controller.
        log["events"].append(step)

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))) or b"{}")
        if self.path in ("/v1/auth/email/start", "/v1/auth/email/verify") and getattr(self.server, "check_entry", False):
            self.server.accept_entry(self.path, body)
        if self.path == "/v1/auth/email/start":
            return self.respond({}, 202)
        if self.path == "/v1/auth/email/verify":
            if body.get("client") != "mobile" or body.get("email") != user["email"] or body.get("code") != "123456":
                return self.respond(dict(code="invalid_code", status=401,
                                         detail="That code didn't work. Send a new one."), 401)
            return self.respond(dict(profile, token="synthetic"))
        if self.headers.get("Authorization") != "Bearer synthetic":
            return self.respond({}, 401)
        help_path = f"/v1/sessions/{VISIT}/help"
        if self.path == help_path or self.path.startswith(help_path + "/"):
            with self.change_lock:
                receipt, status = self.sample_question(body, self.path[len(help_path):])
            return self.respond(receipt, status)
        if self.path == "/v1/auth/sign-out":
            return self.respond({})
        if self.path == "/v1/sessions":
            job = routes[f"/jobs/{WORK_IDS[0]}"]
            if not body.get("id") or body.get("job_id") != job["id"] or body.get("expected_asset_id") != job["asset_id"] or \
                    body.get("symptom") != job["reported_fault"] or body.get("source") != "typed":
                return self.respond({}, 422)
            session = dict(id=body["id"], job_id=WORK_IDS[0], status="active", step_count=1,
                           created_at="2026-07-01T13:00:00Z")
            job.update(status="in_progress", session=session, version=2)
            jobs[1].update(status="in_progress", version=2)
            jobs[1]["details"].update(session=session)
            issue = dict(id="freezer", seq=1, kind="symptom", actor="tech", actor_user_id=user["id"],
                         payload=dict(v=1, text=body["symptom"]))
            prompt = dict(kind="ask", title="Is the freezer display lit?", instruction="Use the status display.",
                          safety=[], choices=["Yes", "No"], citations=[], hypotheses=[])
            step = dict(id="display", seq=2, kind="step_card", payload=dict(v=1, step_number=1,
                        for_seq=1, card=prompt, validation=events[1]["payload"]["validation"]))
            resource = "/sessions/" + session["id"]
            routes[resource] = dict(session, equipment_at_start=job["asset"], events=[issue])
            self.first_check(session, routes[resource], step)
            routes[resource+"/help"] = dict(routes[f"/sessions/{VISIT}/help"], requests=[])
            return self.respond(dict(session=session, event=issue), 201)
        if self.path == "/v1/sync":
            return self.sync(body)
        self.respond({}, 404)

    change_lock = Lock()

    def question_age(self):
        return monotonic() - self.server.question_started

    def sample_history(self):
        # Jo is a scripted recipient on the loopback service. Only a deliberate
        # question starts the clock. A safety report never creates a request.
        history = routes[f"/sessions/{VISIT}/help"]
        rows = history["requests"]
        if rows and rows[0]["status"] in ("sent", "acknowledged"):
            age = self.question_age()
            if age >= 15:
                rows[0] = dict(rows[0], status="acknowledged", acknowledged_at="2026-07-01T12:21:00Z")
            if age >= 30:
                rows[0] = dict(rows[0], status="answered", answered_at="2026-07-01T12:22:00Z",
                               reply="Call me to review the panel.")
        return dict(history, requests=rows.copy())

    def sample_question(self, body, suffix):
        rows = routes[f"/sessions/{VISIT}/help"]["requests"]
        self.sample_history()
        if suffix:
            if not rows or suffix != "/"+rows[0]["id"]+"/cancel":
                return {}, 404
            if body or rows[0]["status"] == "answered":
                return {}, 409
            rows[0] = dict(rows[0], status="cancelled", cancelled_at="2026-07-01T12:21:00Z")
            return rows[0], 200
        try:
            key = UUID(str(body.get("id")))
        except (ValueError, AttributeError):
            return {}, 422
        question = body.get("question")
        if (key.version != 7 or str(key) != body["id"] or body.get("recipient_id") != "lead"
                or not isinstance(question, str) or not question.strip() or len(question) > 1000):
            return {}, 422
        for previous in rows:
            if previous["id"] == str(key):
                return (previous, 200) if previous["question"] == question else ({}, 409)
        if rows and rows[0]["status"] in ("sent", "acknowledged"):
            return {}, 409
        request = dict(id=str(key), session_id=VISIT, job_id=JOB, status="sent",
                       requested_by=user["id"], requester_name=user["name"], recipient_id="lead",
                       recipient_name="Jo Field", recipient_active=True, question=question,
                       requested_at="2026-07-01T12:20:00Z", reference=order["external_ref"],
                       site=asset["site_name"], serial=asset["serial"], equipment="Aero AR-48")
        self.server.question_started = monotonic()
        rows.insert(0, request)
        return request, 201

    @staticmethod
    def end_visit(row):
        job = routes[f"/jobs/{WORK_IDS[0]}"]
        session = job["session"]
        body = row["body"]
        if (not session or row["method"] != "POST" or row["resource_id"] != session["id"]
                or row["path"] != "/v1/sessions/" + session["id"] + "/abandon"
                or body.get("reason") not in ("escalated", "wrong_asset", "fixed_without_app", "other")
                or not body.get("event_id") or len(body.get("note", "")) > 2000):
            return dict(id=row["id"], status=422, problem=dict(detail="Check the reason and visit."))
        live = routes["/sessions/"+session["id"]]
        payload = dict(v=1, reason=body["reason"])
        if body.get("note"):
            payload["note"] = body["note"]
        if session["status"] == "abandoned":
            end = live["events"][-1]
            if end["id"] != body["event_id"] or end["payload"] != payload:
                return dict(id=row["id"], status=409, problem=dict(detail="This diagnosis has ended."))
        else:
            end = dict(id=body["event_id"], seq=len(live["events"])+1, kind="abandoned",
                       actor="tech", actor_user_id=user["id"], created_at="2026-07-01T13:15:00Z", payload=payload)
            session.update(status="abandoned")
            live.update(status="abandoned")
            live["events"].append(end)
            summary = dict(id=session["id"], job_id=job["id"], ended_at=end["created_at"], reason=body["reason"])
            job["ended_diagnoses"] = [summary, *job.get("ended_diagnoses", [])]
            jobs[1]["details"]["ended_diagnoses"] = job["ended_diagnoses"]
        return dict(id=row["id"], status=200, body=dict(session, event=end))

    @staticmethod
    def sample_event(row):
        sent = row["body"]
        kind, payload = sent.get("kind"), sent.get("payload")
        if (row.get("method") != "POST" or row.get("resource_id") != VISIT or not row.get("id")
                or row["id"] != row.get("idempotency_key") or not sent.get("id")
                or not isinstance(payload, dict) or payload.get("v") != 1):
            return dict(id=row.get("id"), status=422)
        for event in events:
            if event["id"] == sent["id"]:
                if event["kind"] != kind or event["payload"] != payload:
                    return dict(id=row["id"], status=409)
                return dict(id=row["id"], status=201, body=dict(session=visit, event=event))
        current = next(event for event in reversed(events) if event["kind"] == "step_card")
        if current["payload"]["validation"].get("technician_stopped"):
            return dict(id=row["id"], status=409)
        target = payload.get("for_card_seq")
        if kind == "reading":
            if len(events) != 2:
                return dict(id=row["id"], status=409)
            if target != 2 or payload.get("quantity") != {"unit": "degF", "value": 54}:
                return dict(id=row["id"], status=422)
            reading = dict(sent, seq=3, actor="tech", actor_user_id="tech", created_at="2026-07-01T12:10:00Z")
            follow = dict(kind="ask", title="Is the fan running?", instruction="Use the status display.",
                          safety=[], choices=["Yes", "No"], citations=[], hypotheses=[])
            events.extend([reading, dict(id="c2", seq=4, kind="step_card", payload=dict(v=1, step_number=2,
                for_seq=3, card=follow, validation=events[1]["payload"]["validation"]))])
            return dict(id=row["id"], status=201, body=dict(session=visit, event=reading))
        expected = {"skip": "unsafe", "feedback": "unsafe_suggestion"}.get(kind)
        note = payload.get("note", "")
        if (not expected or current["seq"] != target or payload.get("reason") != expected
                or payload.get("request_alternative") or not isinstance(note, str) or len(note) > 1000):
            return dict(id=row["id"], status=422)
        report = dict(sent, seq=len(events)+1, actor="tech", actor_user_id="tech",
                      created_at="2026-07-01T12:19:00Z")
        # Match field reads from the API. The disputed direction is no longer visible.
        stop = dict(kind="ask", title="Safety concern reported",
                    instruction="Guided checks have stopped for this visit. Ask a lead to review the risk.",
                    safety=["Do not perform the flagged check."], choices=[], citations=[], hypotheses=[])
        verdict = dict(escalation=True, technician_stopped=True)
        source = current["payload"]
        current["payload"] = dict(source, card=stop, validation=verdict)
        events.extend([report, dict(id=record_id(972), seq=report["seq"]+1, kind="step_card",
            payload=dict(v=1, step_number=source["step_number"]+1, for_seq=report["seq"],
                         card=stop, validation=verdict))])
        return dict(id=row["id"], status=201, body=dict(session=visit, event=report))

    def sync(self, body):
        results = []
        for mutation in body["mutations"]:
            if mutation["path"].endswith("/abandon"):
                with self.change_lock:
                    results.append(self.end_visit(mutation))
            elif mutation["path"] == f"/v1/sessions/{VISIT}/events":
                with self.change_lock:
                    results.append(self.sample_event(mutation))
            else:
                results.append(dict(id=mutation["id"], status=422, problem=dict(detail="Unexpected test action")))
        return self.respond(dict(results=results))


if __name__ == "__main__":
    ThreadingHTTPServer(("127.0.0.1", 8787), Handler).serve_forever()
