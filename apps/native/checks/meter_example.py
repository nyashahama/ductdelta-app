"""Run a separate sample visit to check the upper limit on the meter."""
from http.server import ThreadingHTTPServer
import fixture
import sys


def make_server(port=8787):
    fixture.card.update(
        title="Check the displayed resistance",
        instruction="Read the sample shown on the display.",
        expected={"value": 9000000.01, "unit": "ohm", "tolerance": 0.12},
        safety=["Use the sample display only."],
    )
    fixture.card["citations"][0]["claim"] = "Displayed resistance range"
    if "pressure" in sys.argv:
        fixture.card.update(
            title="Check the displayed differential pressure",
            expected={"value": 0.5, "unit": "inWC", "tolerance": 0.1},
        )
        fixture.card["citations"][0]["claim"] = "Displayed pressure range"
    assert fixture.events[1]["payload"]["card"] == fixture.card
    return ThreadingHTTPServer(("127.0.0.1", port), fixture.Handler)


if __name__ == "__main__":
    with make_server() as server:
        print("Sample resistance check on 127.0.0.1 at port 8787", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
