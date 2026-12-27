"""Catch a sample data change before a long simulator walkthrough."""
import re
import unittest
from pathlib import Path
from xml.etree.ElementTree import fromstring

import fixture
from android_controls import app_nodes


class FieldSelectorTests(unittest.TestCase):
    def test_emulator_launcher_and_keyboard_cannot_receive_field_input(self):
        tree = fromstring("""<hierarchy>
            <node package="com.android.launcher3" class="android.widget.EditText"/>
            <node package="com.android.inputmethod.latin" text="Send code"/>
            <node package="com.ductdelta.mobile" class="android.widget.EditText"/>
            <node class="android.widget.EditText"/>
            <node package="com.ductdelta.mobile.nativepreview" class="android.widget.EditText"/>
            <node package="com.ductdelta.mobile.nativepreview" text="Send code"/>
        </hierarchy>""")
        self.assertEqual(app_nodes(tree[:4]), [])
        self.assertEqual(app_nodes(tree), tree[4:])

    def test_each_ios_work_order_target_is_present_in_the_sample_data(self):
        source = Path(__file__).resolve().parents[1] / "ios/UITests/FieldUITests.swift"
        targets = set(re.findall(r'"((?:job|match)-[a-z0-9-]+)"', source.read_text()))
        self.assertEqual(targets, {
            "job-" + fixture.JOB, "match-" + fixture.WORK_IDS[0], "match-" + fixture.PRIOR,
        })
