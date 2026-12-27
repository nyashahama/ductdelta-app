"""Run after the signed-in field tour on the same Debug iPhone simulator."""
import os
import sqlite3
import subprocess
import sys
from contextlib import closing
from pathlib import Path
from uuid import UUID, uuid4

import upgrade

preview = "com.ductdelta.mobile.nativepreview"


def database(device):
    location = subprocess.check_output(
        ["xcrun", "simctl", "get_app_container", device, preview, "data"], text=True, timeout=30)
    container = Path(location.strip())
    root = container.resolve(strict=True)
    path = root / "Documents/SQLite/ductdelta.db"
    if (root.parts[-7:-1] != ("Devices", device, "data", "Containers", "Data", "Application")
            or str(UUID(root.name)) != root.name.lower()
            or container.is_symlink() or path.resolve() != path):
        raise ValueError("Expected the preview app's own simulator data container")
    return path


def seed(path):
    # An existing folder may have a live database, journal or WAL. Never reuse it.
    path.parent.mkdir(mode=0o700)
    upgrade.seed(path)
    photo = path.parent.parent / upgrade.photo_file
    photo.parent.mkdir(mode=0o700)
    with photo.open("xb") as target:
        target.write(upgrade.source_photo.read_bytes())
    # The same resource also has an unowned change, ineligible for import.
    with closing(sqlite3.connect(path)) as db, db:
        db.execute("""INSERT INTO outbox_mutations
            (id,resource_id,user_id,method,path,body_json,status,last_status_code,created_at)
            SELECT ?,resource_id,NULL,method,path,body_json,status,last_status_code,created_at
            FROM outbox_mutations WHERE user_id=? AND path='/v1/jobs'""", (str(uuid4()), upgrade.primary))


def records(path, remaining=False):
    with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as db:
        db.row_factory = sqlite3.Row
        changes = db.execute("SELECT * FROM outbox_mutations ORDER BY seq").fetchall()
        drafts = db.execute("SELECT * FROM sync_meta ORDER BY key").fetchall()
    if remaining:
        changes = [row for row in changes if row["user_id"] != upgrade.primary]
        drafts = [row for row in drafts if row["key"] != "draft:" + upgrade.primary + ":new-job"]
    return changes, drafts


def run(device):
    device = str(UUID(device)).upper()
    path = database(device)
    seed(path)
    expected = records(path, remaining=True)
    subprocess.run([
        "xcodebuild", "-project", "DuctDelta.xcodeproj", "-scheme", "DuctDelta",
        "-destination", "platform=iOS Simulator,id=" + device,
        "-derivedDataPath", "build/DerivedData", "-resultBundlePath", "build/Upgrade.xcresult",
        "-parallel-testing-enabled", "NO", "-test-timeouts-enabled", "YES",
        "-default-test-execution-time-allowance", "720",
        "-only-testing:FieldUITests/UpgradeUITests", "test-without-building",
    ], check=True, cwd=Path(__file__).resolve().parents[1] / "ios",
        env=dict(os.environ, TEST_RUNNER_DUCTDELTA_UPGRADE="1"))
    # Re-query because Xcode may move the sandbox during installation.
    after = database(device)
    if records(after) != expected:
        raise AssertionError("The move must clear only the matching account’s work")
    with closing(sqlite3.connect(after.as_uri() + "?mode=ro", uri=True)) as db:
        if db.execute("SELECT 1 FROM local_attachments").fetchone() or (after.parent.parent / upgrade.photo_file).exists():
            raise AssertionError("The earlier copy must be retired after migration")


if __name__ == "__main__":
    run(sys.argv[1])
