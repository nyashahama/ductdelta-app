"""Loopback-only synthetic server for rendering checks. Never packaged in either client."""
import json
from pathlib import Path
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlsplit

user = dict(id="tech", name="Alex Field", email="alex@example.test", role="tech", active=True, version=1)
profile = dict(user=user, tenant=dict(id="team", name="Brightline Mechanical", time_zone="America/Chicago",
                                     unit_system="imperial"), expires_at="2099-01-01T00:00:00Z")
asset = dict(id="unit", manufacturer_text="Aero", model_text="AR-48", serial="A1452",
             site_name="Civic Center", site_address="120 Market Street", equipment_model_id="model",
             site_id="site", site_version=1, has_manuals=True, version=1)
visit = dict(id="visit", job_id="job", status="active", created_at="2026-07-01T12:00:00Z")
order = dict(id="job", asset_id="unit", assigned_to="tech", reported_fault="No cooling in the west lobby",
             external_ref="WO-1042", status="in_progress", opened_at="2026-07-01T12:00:00Z", version=1)
details = dict(asset=asset, session=visit, fix_record_ids=[], fix_record_id=None)
jobs = [dict(order, details=details)]
for index, site in enumerate(["Grove Bakery", "Northside Medical Center", "Parkside Apartments"]):
    location = dict(asset, id=f"unit{index}", serial=f"A{1850+index}", site_name=site, site_id=f"site{index}",
                    site_address=["32 Grove Street", "51 North Road", "4 Parkside Drive"][index])
    jobs.append(dict(order, id=f"work{index}", asset_id=location["id"], external_ref=f"WO-{1050+index}", status="open",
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
routes = {
    "/me": profile,
    "/jobs": dict(items=jobs),
    "/jobs/job": dict(order, **details),
    **{"/jobs/" + job["id"]: dict(job, **job["details"]) for job in jobs[1:]},
    **{"/jobs/" + job["id"] + "/follow-up": dict(job=job, pending=None, owners=[user]) for job in jobs[1:]},
    "/jobs/job/follow-up": dict(job=order, pending=None, owners=[user]),
    "/sessions/visit": dict(visit, events=events),
    "/sessions/visit/help": dict(active=True, recipients=[dict(id="lead", name="Jo Field",role="lead")],requests=[]),
    "/assets/unit": dict(asset, nameplate_photo_key="plate", refrigerant="R-410A", voltage="208–230 V", history=[
        dict(job_id="prior", status="closed", opened_at="2026-04-16T13:30:00Z",
             reported_fault="Poor cooling in the lobby", root_cause="Restricted airflow", fix_record_id="report")]),
    "/sessions/archive": dict(id="archive", job_id="prior", status="closed",
        events=[dict(events[0], payload=dict(v=1, text="Poor cooling in the lobby")), events[1],
                dict(id="before", seq=3, kind="reading", payload=dict(v=1, for_card_seq=2,
                     quantity=dict(unit="degF", value=72), confirmed_out_of_range=False))]),
    "/fix-records/report": dict(id="report", job_id="prior", asset_id="unit", session_id="archive", version=1, current_for_job=True,
        confirmed_at="2026-04-16T14:15:00Z", confirmed_by="tech", editable_until="2099-01-01T00:00:00Z",
        root_cause="Restricted airflow", symptom="Poor cooling in the lobby", action="Replaced the return air filter.",
        service_result="restored", parts_used=[dict(part_number="FL-12", quantity=1)],
        notes="Repair check (step 1, ref 2): 72 °F before, 54 °F after.\nVerification: Airflow and cooling restored",
        fsm_summary="Unit: Aero AR-48 (S/N A1452)\nSymptom: Poor cooling in the lobby\nAction taken: Replaced filter"),
    "/library/prefetch": dict(equipment_model_id="model", pages=pages, parts=[], fault_codes=codes),
    "/equipment-models": dict(items=[dict(id="model", manufacturer="Aero", family="AR-48", kind="rooftop")]),
    **{"/library/pages/"+page["id"]: page for page in pages},
    "/auth/sessions": dict(items=[dict(id="device",current=True,user_agent="Field test")]),
}


# Exercise the real protected download, decode and zoom paths with licensed site artwork.
photos = Path(__file__).resolve().parents[2] / "site" / "src" / "assets" / "photos"
pictures = {
    "/sessions/visit/events/s/photos/1": photos / "panel-test.jpg",
    "/sessions/visit/events/s/photos/2": photos / "condenser-rows.jpg",
    "/assets/unit/nameplate": photos / "panel-test.jpg",
}


class Handler(BaseHTTPRequestHandler):
    def respond(self, obj, status=200):
        data = json.dumps(obj).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        path = urlsplit(self.path).path.removeprefix("/v1")
        if self.headers.get("Authorization") != "Bearer synthetic":
            return self.respond({}, 401)
        if path in pictures:
            data = pictures[path].read_bytes()
            self.send_response(200)
            self.send_header("Content-Type", "image/jpeg")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return
        if path == "/library/search":
            params = parse_qs(urlsplit(self.path).query)
            model = params.get("equipment_model_id", [None])[0]
            matches = codes if params.get("q", [""])[0].upper() == "E7" else []
            return self.respond(dict(equipment_model_id=model, fault_codes=matches, hits=[], parts=[]))
        if path in routes:
            return self.respond(routes[path])
        self.respond({}, 404)

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))) or b"{}")
        if self.path == "/v1/auth/email/start":
            return self.respond({}, 202)
        if self.path == "/v1/auth/email/verify" and body.get("client") == "mobile" and body.get("email") == user["email"]:
            return self.respond(dict(profile, token="synthetic"))
        if self.headers.get("Authorization") != "Bearer synthetic":
            return self.respond({}, 401)
        if self.path == "/v1/auth/sign-out":
            return self.respond({})
        if self.path == "/v1/sessions":
            job = routes["/jobs/work0"]
            if not body.get("id") or body.get("job_id") != job["id"] or body.get("expected_asset_id") != job["asset_id"] or \
                    body.get("symptom") != job["reported_fault"] or body.get("source") != "typed":
                return self.respond({}, 422)
            session = dict(id=body["id"], job_id="work0", status="active", created_at="2026-07-01T13:00:00Z")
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
            routes[resource] = dict(session, events=[issue, step])
            routes[resource+"/help"] = routes["/sessions/visit/help"]
            return self.respond(dict(session=session, event=issue), 201)
        if self.path == "/v1/sync":
            results = []
            for mutation in body["mutations"]:
                sent = mutation["body"]
                if mutation["path"] == "/v1/sessions/visit/events" and sent["kind"] == "reading":
                    reading = sent["payload"]
                    if reading["for_card_seq"] != 2 or reading["quantity"] != {"unit": "degF", "value": 54}:
                        return self.respond({}, 422)
                    if len(events) == 2:
                        events.append(dict(sent, seq=3, actor="tech", actor_user_id="tech", created_at="2026-07-01T12:10:00Z"))
                        follow = dict(kind="ask", title="Is the fan running?", instruction="Use the status display.",
                                      safety=[], choices=["Yes", "No"], citations=[], hypotheses=[])
                        events.append(dict(id="c2", seq=4, kind="step_card", payload=dict(v=1, step_number=2,
                            for_seq=3, card=follow, validation=events[1]["payload"]["validation"])))
                    results.append(dict(id=mutation["id"], status=201, body=dict(session=visit, event=events[2])))
                else:
                    results.append(dict(id=mutation["id"], status=422, problem=dict(detail="Unexpected test action")))
            return self.respond(dict(results=results))
        self.respond({}, 404)


if __name__ == "__main__":
    ThreadingHTTPServer(("127.0.0.1", 8787), Handler).serve_forever()
