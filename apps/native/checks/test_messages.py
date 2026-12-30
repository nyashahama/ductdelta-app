"""Keep field terminology consistent while allowing platform-specific controls."""
from pathlib import Path
import re
import unittest


NATIVE = Path(__file__).resolve().parents[1]
SWIFT = NATIVE / "ios/Sources/FieldKit"
KOTLIN = NATIVE / "android/app/src/main/java/com/ductdelta/mobile"
IOS_MESSAGES = SWIFT / "Messages"
ANDROID_MESSAGES = KOTLIN / "messages"


def catalogue(folder, extension):
    # Compare literal declarations only. Sentences with arguments and plurals
    # are exercised by the clients' own unit tests.
    literal = re.compile(r'^\s*(?:static let|const val) (\w+)\s*=\s*"([^"\n]*)"\s*$', re.MULTILINE)
    return {p.stem: dict(literal.findall(p.read_text())) for p in folder.glob("*Strings." + extension)}


class NativeMessagesTests(unittest.TestCase):
    def test_visit_note_distinguishes_local_drafts_from_team_notes(self):
        # A synced observation is in the office transcript. Calling it private
        # can suggest only the author will see it.
        for source, ext in ((IOS_MESSAGES, "swift"), (ANDROID_MESSAGES, "kt")):
            with self.subTest(platform=ext):
                labels = catalogue(source, ext)["VisitStrings"]
                self.assertIn("team", labels["noteHint"].lower())
                self.assertNotIn("private", labels["noteHint"].lower())
                info = labels["noteInfo"].lower()
                self.assertIn("phone", info)
                self.assertIn("team", info)
                self.assertIn("visit log", info)

    def test_shared_labels_match(self):
        swift = catalogue(IOS_MESSAGES, "swift")
        kotlin = catalogue(ANDROID_MESSAGES, "kt")
        self.assertEqual(set(swift), set(kotlin))
        for group in ("CommonStrings", "ReportStrings", "VisitStrings", "ReadingStrings", "SyncStrings"):
            self.assertTrue(swift[group] and kotlin[group], group)
        for group, labels in swift.items():
            # The App Store and Google Play, for example, need distinct keys.
            other = kotlin[group]
            for key in sorted(labels.keys() & other.keys()):
                self.assertEqual(labels[key], other[key], f"{group}.{key}")

    def test_screen_titles_match_independently_of_saved_identifiers(self):
        ios = (IOS_MESSAGES / "ScreenStrings.swift").read_text()
        android = (ANDROID_MESSAGES / "ScreenStrings.kt").read_text()
        swift = dict(re.findall(r'case \.(\w+):\s*return "([^"]+)"', ios))
        kotlin = dict(re.findall(r'Page\.(\w+) ->\s*"([^"]+)"', android))
        self.assertTrue({"day", "visit", "repair", "log", "signOut"} <= swift.keys())
        self.assertEqual({name.upper(): title for name, title in swift.items()}, kotlin)
        self.assertEqual(len(set(swift.values())), len(swift))

    def test_visit_event_names_and_reason_codes_match(self):
        ios = (IOS_MESSAGES / "VisitStrings.swift").read_text()
        android = (ANDROID_MESSAGES / "VisitStrings.kt").read_text()
        swift = dict(re.findall(r'case "(\w+)":\s*return "([^"]+)"', ios))
        kotlin = dict(re.findall(r'"(\w+)" ->\s*"([^"]+)"', android))
        self.assertTrue({"no_access", "unsafe_suggestion", "conclusion_rejected"} <= swift.keys())
        self.assertEqual(swift, kotlin)

    def test_screen_copy_uses_message_keys(self):
        direct = re.compile(
            r'\b(?:[Cc]opy|[Hh]eading|[Kk]icker|[Ll]ink|[Aa]ction|[Ww]arning|accessibilityLabel|Alert|Text)'
            r'\(\s*"[A-Za-z]'
        )
        # Restrict this check to visible labels. Wire values, persisted keys,
        # reading symbols and icon names are not English screen copy.
        for folder, extension in ((NATIVE / "ios/DuctDelta", "swift"), (KOTLIN, "kt")):
            for source in sorted(folder.glob("*." + extension)):
                self.assertEqual(direct.findall(source.read_text()), [], source.name)

    def test_empty_day_offers_only_available_actions(self):
        for folder, extension in ((IOS_MESSAGES, "swift"), (ANDROID_MESSAGES, "kt")):
            day = catalogue(folder, extension)["DayStrings"]
            self.assertIn("Reconnect", day["emptyOffline"])
            self.assertNotIn("refresh", day["emptyOffline"].lower())
            self.assertIn("Refresh", day["tryAgain"])

    def test_report_names_the_decision_separately_from_service_at_visit(self):
        for folder, extension in ((IOS_MESSAGES, "swift"), (ANDROID_MESSAGES, "kt")):
            report = catalogue(folder, extension)["ReportStrings"]
            self.assertIn("callback", report["outcome"].lower())
            self.assertNotEqual(report["waitingOutcome"], report["unknownOutcome"])
