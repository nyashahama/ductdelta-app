"""Loopback-only synthetic server for rendering checks. Never packaged in either client."""
import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit

user = dict(id="tech", name="Alex Field", email="alex@example.test", role="tech", active=True, version=1)
profile = dict(user=user, tenant=dict(id="team", name="Brightline Mechanical", time_zone="America/Chicago",
                                     unit_system="imperial"), expires_at="2099-01-01T00:00:00Z")
asset = dict(id="unit", manufacturer_text="Aero", model_text="AR-48", serial="A1452",
             site_name="Civic Center", site_address="120 Market Street", equipment_model_id="model",
             site_id="site", has_manuals=True, version=1)
visit = dict(id="visit", job_id="job", status="active", created_at="2026-07-01T12:00:00Z")
order = dict(id="job", asset_id="unit", assigned_to="tech", reported_fault="No cooling in the west lobby",
             external_ref="WO-1042", status="in_progress", opened_at="2026-07-01T12:00:00Z", version=1)
details = dict(asset=asset, session=visit, fix_record_ids=[], fix_record_id=None)
jobs = [dict(order, details=details)]
for index, site in enumerate(["Grove Bakery", "Northside Medical Center", "Parkside Apartments"]):
    jobs.append(dict(order, id=f"work{index}", external_ref=f"WO-{1050+index}", status="open",
                     reported_fault=["Freezer temperature rising", "Intermittent fan noise", "Water near the air handler"][index],
                     details=dict(details, session=None, asset=dict(asset, site_name=site))))
card = dict(kind="test", title="Check supply air temperature", instruction="Read the temperature shown on the display.",
            expected=dict(value=55, unit="degF", tolerance=3), safety=["Keep all equipment guards in place."],
            citations=[dict(source="page", id="page", verified=True, claim="Operating temperature range", label="AR-48 · Page 3")],
            hypotheses=[])
events = [dict(id="s", seq=1, kind="symptom", payload=dict(v=1, text=order["reported_fault"])),
          dict(id="c", seq=2, kind="step_card", payload=dict(v=1, step_number=1, for_seq=1, card=card,
               validation=dict(evidence_reviewed=True, unverified_claims=False, escalation=False)))]
routes = {
    "/me": profile,
    "/jobs": dict(items=jobs),
    "/jobs/job": dict(order, **details),
    "/jobs/job/follow-up": dict(job=order, pending=None, owners=[user]),
    "/sessions/visit": dict(visit, events=events),
    "/sessions/visit/help": dict(active=True, recipients=[dict(id="lead", name="Jo Field",role="lead")],requests=[]),
    "/assets/unit": dict(asset, history=[]),
    "/library/search": dict(hits=[dict(page_id="page", document_title="AR-48 Service Manual", number=3,
                                       kind="spec", snippet="Operating temperature range")]),
    "/library/pages/page": dict(id="page", document_title="AR-48 Service Manual", number=3, kind="spec",
                                warnings=["Follow the manufacturer’s safety procedures."], text="Supply air specifications"),
    "/auth/sessions": dict(items=[dict(id="device",current=True,user_agent="Field test")]),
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
        if path in routes:
            return self.respond(routes[path])
        self.respond({}, 404)

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))) or b"{}")
        if self.path == "/v1/auth/email/start":
            return self.respond({}, 202)
        if self.path == "/v1/auth/email/verify" and body.get("client") == "mobile" and body.get("email") == user["email"]:
            return self.respond(dict(profile, token="synthetic"))
        if self.path == "/v1/auth/sign-out":
            return self.respond({})
        if self.path == "/v1/sync":
            return self.respond(dict(results=[dict(id=m["id"], status=201, body={}) for m in body["mutations"]]))
        self.respond({}, 404)


if __name__ == "__main__":
    ThreadingHTTPServer(("127.0.0.1", 8787), Handler).serve_forever()
