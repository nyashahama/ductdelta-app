"""Catch a sample data change before a long simulator walkthrough."""
import re
import unittest
from pathlib import Path

import fixture


class FieldSelectorTests(unittest.TestCase):
    def test_each_ios_work_order_target_is_present_in_the_sample_data(self):
        source = Path(__file__).resolve().parents[1] / "ios/UITests/FieldUITests.swift"
        targets = set(re.findall(r'"((?:job|match)-[a-z0-9-]+)"', source.read_text()))
        self.assertEqual(targets, {
            "job-" + fixture.JOB, "match-" + fixture.WORK_IDS[0], "match-" + fixture.PRIOR,
        })
