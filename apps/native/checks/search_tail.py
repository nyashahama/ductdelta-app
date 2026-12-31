"""Long descriptions for the focused Find a job test on a disposable simulator."""
from http.server import ThreadingHTTPServer

from fixture import Handler, jobs

if __name__ == "__main__":
    for job, tail in zip(jobs[1:3], ("East probe reads FL-003.20.", "West probe reads FL-003.21.")):
        job["reported_fault"] = "Fan cycles after a restart. " * 8 + tail
    ThreadingHTTPServer(("127.0.0.1", 8787), Handler).serve_forever()
