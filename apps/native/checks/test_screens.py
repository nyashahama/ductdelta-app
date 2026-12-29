import json
import tempfile
import unittest
from pathlib import Path

from screens import collect


class SimulatorScreens(unittest.TestCase):
    def test_only_named_screens_are_in_the_zip(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            output = root / "screens"
            rows = []
            for n, label in enumerate(("02-day", "03-job", "failed", "Screenshot", "../bad", "03-job",
                                       "100-offline-stop", "103-lead", "1-short", "005-zero", "1000-too-long")):
                name = f"{n}.png"
                (root / name).write_text(str(n))
                rows.append({
                    "exportedFileName": name,
                    "suggestedHumanReadableName": label + "_0_12345678-1234-ABCD-EFAB-1234567890AA.png",
                })
            rows.append({"exportedFileName": "../unrelated", "suggestedHumanReadableName": "04-reading.png"})
            (root / "manifest.json").write_text(json.dumps([{"attachments":rows}]))
            collect(root, output)
            self.assertEqual(
                {p.name:p.read_text() for p in output.iterdir()},
                {"02-day.png":"0", "03-job.png":"1", "failed.png":"2", "03-job-2.png":"5",
                 "100-offline-stop.png":"6", "103-lead.png":"7"}
            )
