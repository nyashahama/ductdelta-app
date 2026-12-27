"""Seed the Debug preview sandbox with synthetic Expo upgrade data."""
import json
import pathlib
import re
import sqlite3
import subprocess
import tempfile
import uuid

import fixture

source_photo = fixture.photos / "panel-test.jpg"
photo_file = "pending/" + fixture.record_id(910) + ".jpg"
photo_id = fixture.record_id(911)


def photo_body(key):
    return dict(id=photo_id, kind="photo", client_created_at="2026-07-01T12:21:55Z",
                payload=dict(v=1, key=key, caption="Service panel before inspection"))


old = pathlib.Path(__file__).resolve().parents[2] / "mobile/src/offline/migrations.ts"
primary = "#http%3A%2F%2F127.0.0.1%3A8787#tech"
other_user = "#http%3A%2F%2F127.0.0.1%3A8787#another"
other_server = "#https%3A%2F%2Ffield.example.test#tech"
package = "com.ductdelta.mobile.nativepreview"


# A refused creation, its exact selection and the first manual report held
# behind that selection. Only the original selection may be replaced.
work_id, create_id, link_id, close_id = map(fixture.record_id, (920,921,922,923))
entered = dict(id=fixture.record_id(924), site_id=fixture.record_id(925), manufacturer_text="Aero",
               model_text="RT-48",serial="T-7021",refrigerant="R-410A",voltage="230 V")
preview = dict(entered,site_name="Maple Market",site_address="310 Market Street")
existing = dict(entered,id=fixture.record_id(926),site_id=fixture.record_id(927),model_text="RT-48B",
                site_name="Maple Market",site_address="312 Market Street",site_version=1,version=3,
                has_manuals=False)


def add_duplicate(db):
    job = "/v1/jobs/" + work_id
    fix = dict(id=fixture.record_id(928),accepted_brain_conclusion=False,symptom="Fan rattles",
               root_cause="Loose bracket",action="Replaced bracket",service_result="restored",
               notes="Verification: Fan runs quietly",fault_codes=["E9"],refrigerant=[],
               parts_used=[dict(part_number="BR-10",quantity=1)])
    rows = [
        (create_id,"POST","/v1/assets",entered,None,409,json.dumps(existing),None),
        (link_id,"PATCH",job,dict(asset_id=entered["id"]),'"1"',424,None,json.dumps(preview)),
        (close_id,"POST",job+"/close",dict(expected_asset_id=entered["id"],expected_fix_count=0,
                                        fix_record=fix),None,424,None,None),
    ]
    for key,method,path,body,match,status,current,unit in rows:
        db.execute("""INSERT INTO outbox_mutations
                    (id,resource_id,user_id,method,path,body_json,if_match,idempotency_key,status,
                     last_status_code,server_current,unit_preview_json,created_at)
                    VALUES (?,?,?,?,?,?,?,?,'needs_attention',?,?,?,?)""",
                   (key,work_id,primary,method,path,json.dumps(body),match,None if key==create_id else key,
                    status,current,unit,"2026-07-01T14:12:05Z"))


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
        event = photo_id
        local = "local://" + event
        body = photo_body(local)
        saved = body["client_created_at"]
        db.execute("""INSERT INTO outbox_mutations
                    (id,resource_id,user_id,method,path,body_json,status,last_status_code,last_error,created_at)
                    VALUES (?,?,?,'POST',?,?,'needs_attention',404,'upload_not_found: expired',?)""",
                    (event, fixture.VISIT, primary, f"/v1/sessions/{fixture.VISIT}/events", json.dumps(body), saved))
        db.execute("""INSERT INTO local_attachments
                    (local_ref,mutation_id,kind,content_type,local_uri,bytes,created_at)
                    VALUES (?,?,'photo','image/jpeg',?,?,?)""",
                    (local,event,photo_file,source_photo.stat().st_size,saved))
        add_duplicate(db)
    db.close()


def install():
    with tempfile.TemporaryDirectory() as folder:
        path = pathlib.Path(folder) / "original.db"
        seed(path)
        subprocess.run(["adb","shell","-T",f"run-as {package} sh -c 'mkdir -p files/pending && cat > files/{photo_file}'"],
                       input=source_photo.read_bytes(), check=True, timeout=20)
        subprocess.run(["adb","shell","-T",f"run-as {package} sh -c 'mkdir -p files/SQLite && cat > files/SQLite/ductdelta.db'"],
                       input=path.read_bytes(), check=True, timeout=20)
        assert path.read_bytes() == database()


def database():
    return subprocess.check_output(["adb","exec-out","run-as",package,"cat","files/SQLite/ductdelta.db"],timeout=20)


def check():
    with tempfile.TemporaryDirectory() as folder:
        path = pathlib.Path(folder) / "moved.db"
        path.write_bytes(database())
        subprocess.run(["adb","shell","run-as",package,"test","!","-e","files/"+photo_file],
                       check=True, timeout=20)
        with sqlite3.connect(path) as db:
            assert not db.execute("SELECT 1 FROM local_attachments").fetchone()
            assert sorted(row[0] for row in db.execute("SELECT user_id FROM outbox_mutations")) == sorted((other_user,other_server))
            assert sorted(row[0] for row in db.execute("SELECT key FROM sync_meta WHERE key like 'draft:%'")) == sorted(
                "draft:"+owner+":new-job" for owner in (other_user,other_server))
        db.close()
