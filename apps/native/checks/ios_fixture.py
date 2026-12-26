"""Deliver a real, fixed system URL on iOS simulator versions where
XCUIApplication.open launches a fresh process without the URL."""
import subprocess
import sys
from uuid import UUID

from fixture import Handler, ThreadingHTTPServer


class Simulator(Handler):
    def do_GET(self):
        if self.path != "/__simulator/open-about":
            return super().do_GET()
        subprocess.run(
            ["xcrun", "simctl", "openurl", self.server.device, "ductdelta-preview://profile/about"],
            timeout=30, check=True,
        )
        self.respond({"opened": True})


if __name__ == "__main__":
    with ThreadingHTTPServer(("127.0.0.1", 8787), Simulator) as server:
        server.device = str(UUID(sys.argv[1])).upper()
        server.serve_forever()
