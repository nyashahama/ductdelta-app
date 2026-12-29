"""Pair equivalent walkthrough states without guessing from the capture number."""
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from review import build


class PhoneReview(unittest.TestCase):
    def test_manual_and_large_text_use_different_numbers_on_each_platform(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            iphone = root / "ios-screens/attachments"
            android = root / "android-screens-36"
            for folder, files in (
                (iphone, ["16-manual", "15-large-type", "03-job", "01-login", "failed"]),
                (android, ["17-manual", "16-large-text", "03-work-order", "93-landscape-day"]),
            ):
                folder.mkdir(parents=True)
                for name in files:
                    (folder / (name + ".png")).touch()
            (android / "02-day.png").symlink_to(iphone / "01-login.png")
            html = build(root, "ios-screens", "android-screens-36")
            self.assertNotIn("failed.png", html)
            self.assertNotIn("02-day.png", html)
            self.assertIn("3 paired", html)
            self.assertIn("93-landscape-day.png", html)
            manual = next(row for row in html.split("</section>") if "16-manual.png" in row)
            self.assertIn("17-manual.png", manual)
            self.assertNotIn("16-large-text.png", manual)

    def test_empty_run_does_not_pass_as_a_review(self):
        with TemporaryDirectory() as tmp:
            with self.assertRaises(ValueError):
                build(Path(tmp), "ios-screens", "android-screens-36")
