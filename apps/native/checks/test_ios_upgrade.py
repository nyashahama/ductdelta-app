"""Exercise simulator sandbox guards and the post-move check without Xcode."""
import json
import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

import ios_upgrade
import upgrade


class SimulatorUpgradeTests(unittest.TestCase):
    def setUp(self):
        sandbox = tempfile.TemporaryDirectory()
        self.addCleanup(sandbox.cleanup)
        self.device = str(uuid4()).upper()
        self.root = Path(sandbox.name) / "Devices" / self.device / "data/Containers/Data/Application" / str(uuid4())
        self.documents = self.root / "Documents"
        self.documents.mkdir(parents=True)
        self.db = self.documents / "SQLite/ductdelta.db"

    def run_check(self, move):
        with patch("subprocess.check_output", return_value=str(self.root) + "\n") as locate, \
             patch("subprocess.run", side_effect=move):
            ios_upgrade.run(self.device)
            for call in locate.call_args_list:
                self.assertEqual(call.args[0], ["xcrun", "simctl", "get_app_container", self.device,
                                                "com.ductdelta.mobile.nativepreview", "data"])

    def test_only_confirmed_owner_may_disappear(self):
        def move(command, **kwargs):
            self.assertIn("platform=iOS Simulator,id=" + self.device, command)
            self.assertIn("-only-testing:FieldUITests/UpgradeUITests", command)
            self.assertEqual(kwargs["env"]["TEST_RUNNER_DUCTDELTA_UPGRADE"], "1")
            with sqlite3.connect(self.db) as db:
                self.assertEqual(db.execute("PRAGMA user_version").fetchone(), (5,))
                self.assertCountEqual([row[0] for row in db.execute("SELECT user_id FROM outbox_mutations")],
                                      [upgrade.primary] * 5 + [upgrade.other_user, upgrade.other_server, None])
                group = db.execute("""SELECT path, body_json, last_status_code, server_current, unit_preview_json
                                     FROM outbox_mutations WHERE resource_id=? ORDER BY seq""", (upgrade.work_id,)).fetchall()
                self.assertEqual([r[2] for r in group], [409, 424, 424])
                self.assertEqual(json.loads(group[0][3]),upgrade.existing)
                self.assertEqual(json.loads(group[1][4]),upgrade.preview)
                self.assertEqual(json.loads(group[2][1])["expected_asset_id"],upgrade.entered["id"])
                local, size, key, ident, body, code = db.execute("""
                    SELECT a.local_uri, a.bytes, a.local_ref, m.id, m.body_json, m.last_error
                    FROM local_attachments a JOIN outbox_mutations m ON m.id=a.mutation_id
                    WHERE m.user_id=?""", (upgrade.primary,)).fetchone()
                self.assertEqual(json.loads(body)["id"], ident)
                self.assertEqual(json.loads(body)["payload"]["key"], key)
                self.assertTrue(code.startswith("upload_not_found:"))
                photo = self.documents / local
                self.assertEqual(len(photo.read_bytes()), size)
                self.assertEqual(db.execute("DELETE FROM local_attachments WHERE mutation_id=?", (ident,)).rowcount,1)
                for table, key, owner, count in (("outbox_mutations", "user_id", upgrade.primary, 5),
                                          ("sync_meta", "key", "draft:" + upgrade.primary + ":new-job", 1)):
                    self.assertEqual(db.execute(f"DELETE FROM {table} WHERE {key}=?", (owner,)).rowcount, count)
            db.close()
            photo.unlink()
        self.run_check(move)

    def test_move_must_retire_the_copied_attachment(self):
        def leak(*args, **kwargs):
            with sqlite3.connect(self.db) as db:
                db.execute("DELETE FROM outbox_mutations WHERE user_id=?", (upgrade.primary,))
                db.execute("DELETE FROM sync_meta WHERE key=?", ("draft:" + upgrade.primary + ":new-job",))
            db.close()
        with self.assertRaises(AssertionError):
            self.run_check(leak)

    def test_no_move_fails_even_if_xcode_reports_success(self):
        with self.assertRaises(AssertionError):
            self.run_check(None)

    def test_removing_unrelated_work_fails(self):
        def wipe(*args, **kwargs):
            with sqlite3.connect(self.db) as db:
                db.executescript("DELETE FROM outbox_mutations; DELETE FROM sync_meta;")
            db.close()
        with self.assertRaises(AssertionError):
            self.run_check(wipe)

    def test_changed_unrelated_draft_fails_even_with_correct_counts(self):
        def corrupt(*args, **kwargs):
            with sqlite3.connect(self.db) as db:
                db.execute("DELETE FROM outbox_mutations WHERE user_id=?", (upgrade.primary,))
                db.execute("DELETE FROM sync_meta WHERE key=?", ("draft:" + upgrade.primary + ":new-job",))
                db.execute("UPDATE sync_meta SET value='{}'")
            db.close()
        with self.assertRaises(AssertionError):
            self.run_check(corrupt)

    def test_never_overwrite_an_existing_database(self):
        self.db.parent.mkdir()
        self.db.write_bytes(b"existing")
        with self.assertRaises(FileExistsError):
            self.run_check(None)
        self.assertEqual(self.db.read_bytes(), b"existing")

    def test_refuse_another_device(self):
        self.device = str(uuid4()).upper()
        with self.assertRaises(ValueError):
            self.run_check(None)
        self.assertFalse(self.db.exists())

    def test_refuse_redirected_documents(self):
        self.documents.rmdir()
        self.documents.symlink_to(self.root.parent, target_is_directory=True)
        with self.assertRaises(ValueError):
            self.run_check(None)
        self.assertFalse(self.db.exists())

    def test_refuse_redirected_container(self):
        redirected = self.root.with_name(str(uuid4()))
        self.root.rename(redirected)
        self.root.symlink_to(redirected, target_is_directory=True)
        with self.assertRaises(ValueError):
            self.run_check(None)
        self.assertFalse(self.db.exists())
