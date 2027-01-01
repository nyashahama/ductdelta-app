"""Migrate Fly's private database before replacing a compatible release."""

import json
import os
import re
import socket
import subprocess
import sys
import time
from pathlib import Path


def history(report):
    versions = {"app": {}, "river": {}}
    for line in report.splitlines():
        source, number, state = line.split("\t")
        version = int(number)
        if (source not in versions or version in versions[source]
                or state not in ("applied", "pending")):
            raise ValueError("Unexpected migration status")
        versions[source][version] = state
    # This pipeline upgrades the provisioned database, never an empty cluster.
    if versions["app"].get(105) != "applied" or versions["river"].get(8) != "applied":
        raise ValueError("Missing production baseline")
    return versions


def migrate(directory, admin, backup):
    before = history(admin("status"))
    if "pending" in before["river"].values():
        raise ValueError("Review River upgrades separately for old worker compatibility")
    app = before["app"]
    pending = [v for v in app if app[v] == "pending"]
    if not pending:
        print("Application and River migrations are current")
        return
    if min(pending) <= max(v for v in app if app[v] == "applied"):
        raise ValueError("Out-of-order migration requires operator review")
    for version in pending:
        path, = directory.glob(f"{version:05d}_*.sql")
        sql = path.read_text().lower()
        # Catch common mistakes. Reviewers must still establish compatibility.
        up = re.split(r"(?m)^\s*--\s*\+goose\s+down\s*$", sql, maxsplit=1)[0]
        if (re.search(r"\b(drop|truncate|rename|delete\s+from|set\s+not\s+null)\b", up)
                or sql.splitlines()[:1] != ["-- ductdelta: expand"]
                or "minimum_reader" in sql or re.search(r"\+goose\s+no\s+transaction", sql)):
            raise ValueError(f"Migration {version} requires a coordinated release")
    print(f"Pending expansion migrations: {sorted(pending)}", flush=True)
    backup()
    admin("up")
    after = history(admin("status"))
    for source, versions in before.items():
        if after[source] != dict.fromkeys(versions, "applied"):
            raise ValueError(f"Incomplete {source} migration")


def data_volume(volumes):
    attached = [v["id"] for v in volumes if v["name"] == "pgdata" and v["attached_machine_id"]]
    if len(attached) != 1:
        raise ValueError("Expected one attached pgdata volume")
    return attached[0]


def fly(*args):
    result = subprocess.run(["flyctl", "volumes", *args,
                             "--app", "ductdelta-db", "--json"],
                            check=True, stdout=subprocess.PIPE, text=True, timeout=45)
    if "list" in args:
        return json.loads(result.stdout)


def snapshot(command, volume):
    existing = {s["id"] for s in command("snapshots", "list", volume)}
    command("snapshots", "create", volume)
    deadline = time.monotonic() + 900
    while time.monotonic() < deadline:
        for item in command("snapshots", "list", volume):
            if item["id"] in existing:
                continue
            if item["status"] == "failed":
                raise RuntimeError("Pre-migration snapshot failed")
            if item["status"] == "created" and item["size"] > 0:
                print("Pre-migration snapshot:", item["id"], flush=True)
                return
        time.sleep(10)
    raise TimeoutError("No completed pre-migration snapshot")


def main(image):
    password = os.environ.pop("DB_OWNER_PASSWORD")
    if not re.fullmatch("[0-9a-f]{64}", password):
        raise ValueError("Expected the provisioned owner credential")
    dsn = (f"postgres://ductdelta_owner:{password}@127.0.0.1:15483/ductdelta"
           "?sslmode=disable&connect_timeout=10&lock_timeout=5s&statement_timeout=120s")

    def admin(command):
        result = subprocess.run(
            ["docker", "run", "--rm", "--pull=never", "--network", "host", "--read-only",
             "--cap-drop", "ALL", "--env", "DATABASE_OWNER_URL", image,
             "/usr/local/bin/ductdelta-admin", "migrate", command],
            env={"PATH": os.environ["PATH"], "DATABASE_OWNER_URL": dsn},
            check=True, stdout=subprocess.PIPE, text=True)
        return result.stdout

    with subprocess.Popen(["flyctl", "proxy", "--app", "ductdelta-db",
                           "--bind-addr", "127.0.0.1", "15483:5432"]) as tunnel:
        try:
            for _ in range(60):
                if tunnel.poll() is not None:
                    raise RuntimeError("Fly proxy stopped")
                try:
                    with socket.create_connection(("127.0.0.1", 15483), timeout=1):
                        break
                except OSError:
                    time.sleep(1)
            else:
                raise TimeoutError("Fly proxy did not start")
            migrate(Path("internal/store/migrations"), admin,
                    lambda: snapshot(fly, data_volume(fly("list"))))
        finally:
            tunnel.terminate()


if __name__ == "__main__":
    main(sys.argv[1])
