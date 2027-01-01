import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

import fly_migrate as release

CURRENT = "app\t105\tapplied\nriver\t8\tapplied\n"
PENDING = CURRENT + "app\t106\tpending\n"
EXPAND = "-- ductdelta: expand\n-- +goose Up\nCREATE TABLE example (id int);\n"


class MigrationTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.sql = Path(tmp.name) / "00106_example.sql"
        self.sql.write_text(EXPAND)
        self.calls = []

    def run_release(self, *results):
        def admin(command):
            self.calls.append(command)
            return next(responses)

        responses = iter(results)
        release.migrate(self.sql.parent, admin, lambda: self.calls.append("snapshot"))

    def test_current_is_read_only(self):
        self.run_release(CURRENT)
        self.assertEqual(self.calls, ["status"])

    def test_expand_after_snapshot_then_verify(self):
        self.run_release(PENDING, "", PENDING.replace("pending", "applied"))
        self.assertEqual(self.calls, ["status", "snapshot", "up", "status"])

    def test_reject_unsafe_or_unrecognized_history(self):
        for report in ("", "unknown", "app\t105\tapplied\n",
                       CURRENT + "app\t104\tpending\n", CURRENT + "river\t9\tpending\n",
                       PENDING + "app\t107\tpending\n"):
            with self.subTest(report=report), self.assertRaises(ValueError):
                self.run_release(report)
        self.assertEqual(set(self.calls), {"status"})

    def test_no_unreviewed_contract_or_nontransactional_change(self):
        for sql in (EXPAND.split("\n", 1)[1], EXPAND + "UPDATE schema_compatibility SET minimum_reader=106;",
                    EXPAND + "DROP TABLE example;", EXPAND + "-- +goose NO TRANSACTION\n"):
            self.sql.write_text(sql)
            with self.subTest(sql=sql), self.assertRaises(ValueError):
                self.run_release(PENDING)
        self.assertEqual(set(self.calls), {"status"})

    def test_stop_on_backup_failure_and_on_incomplete_migration(self):
        admin = Mock(return_value=PENDING)
        with self.assertRaises(TimeoutError):
            release.migrate(self.sql.parent, admin, Mock(side_effect=TimeoutError))
        admin.assert_called_once_with("status")
        with self.assertRaises(ValueError):
            self.run_release(PENDING, "", PENDING)

    def test_no_retry_after_failed_up(self):
        admin = Mock(side_effect=[PENDING, RuntimeError])
        with self.assertRaises(RuntimeError):
            release.migrate(self.sql.parent, admin, Mock())
        self.assertEqual(admin.call_count, 2)

    def test_require_one_attached_data_volume(self):
        volume = {"id": "vol_test", "name": "pgdata", "attached_machine_id": "machine"}
        self.assertEqual(release.data_volume([volume]), "vol_test")
        for volumes in ([], [volume, volume], [dict(volume, attached_machine_id=None)]):
            with self.assertRaises(ValueError):
                release.data_volume(volumes)

    @patch("fly_migrate.time.sleep")
    def test_wait_for_new_completed_snapshot(self, sleep):
        old = {"id": "old", "status": "created", "size": 50}
        new = {"id": "new", "status": "running", "size": 0}
        fly = Mock(side_effect=[[old], None, [old, new], [dict(new, status="created", size=100), old]])
        release.snapshot(fly, "vol_test")
        self.assertEqual(fly.call_count, 4)
        sleep.assert_called_once()
