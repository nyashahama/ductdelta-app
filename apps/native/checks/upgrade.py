"""Seed a debug-only Android sandbox with synthetic Expo upgrade data."""
import json
import pathlib
import re
import sqlite3
import subprocess
import tempfile
import uuid

old = pathlib.Path(__file__).resolve().parents[2] / "mobile/src/offline/migrations.ts"
primary = "#http%3A%2F%2F127.0.0.1%3A8787#tech"
other_user = "#http%3A%2F%2F127.0.0.1%3A8787#another"
other_server = "#https%3A%2F%2Ffield.example.test#tech"
package = "com.ductdelta.mobile.nativepreview"


def seed(path):
    migrations = re.findall(r"^\s*\x60(.*?)\x60,", old.read_text(), re.MULTILINE | re.DOTALL)
    assert len(migrations) == 5, "Review the native upgrade for a new on-device schema"
    with sqlite3.connect(path) as db:
        for version, script in enumerate(migrations, start=1):
            db.executescript(script)
            db.execute(f"PRAGMA user_version={version}")
        for owner in (primary, other_user, other_server):
            job = str(uuid.uuid4())
            fault = "Earlier compressor note" if owner == primary else "Private unrelated note"
            db.execute("INSERT INTO sync_meta VALUES (?,?)", ("draft:"+owner+":new-job", json.dumps(
                dict(id=str(uuid.uuid4()), fault=fault, site=None))))
            db.execute("""INSERT INTO outbox_mutations (id,resource_id,user_id,method,path,body_json,status,
                       last_status_code,created_at) VALUES (?,?,?,'POST','/v1/jobs',?,'needs_attention',409,?)""",
                       (job,job,owner,json.dumps(dict(id=job,reported_fault=fault)), "2026-01-01T10:00:00Z"))
    db.close()


def install():
    with tempfile.TemporaryDirectory() as folder:
        path = pathlib.Path(folder) / "original.db"
        seed(path)
        subprocess.run(["adb","shell","-T",f"run-as {package} sh -c 'mkdir -p files/SQLite && cat > files/SQLite/ductdelta.db'"],
                       input=path.read_bytes(), check=True, timeout=20)
        assert path.read_bytes() == database()


def database():
    return subprocess.check_output(["adb","exec-out","run-as",package,"cat","files/SQLite/ductdelta.db"],timeout=20)


def check():
    with tempfile.TemporaryDirectory() as folder:
        path = pathlib.Path(folder) / "moved.db"
        path.write_bytes(database())
        with sqlite3.connect(path) as db:
            assert sorted(row[0] for row in db.execute("SELECT user_id FROM outbox_mutations")) == sorted((other_user,other_server))
            assert sorted(row[0] for row in db.execute("SELECT key FROM sync_meta WHERE key like 'draft:%'")) == sorted(
                "draft:"+owner+":new-job" for owner in (other_user,other_server))
        db.close()
