"""Check a lost sync acknowledgement on the synthetic device server."""
import json
import unittest
from contextlib import closing
from http.client import HTTPConnection, RemoteDisconnected
from threading import Thread

from device_fixture import DeviceServer, DeviceHandler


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
        self.row = dict(id=key, idempotency_key=key, resource_id="visit",
                        path="/v1/sessions/visit/events", method="POST",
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
