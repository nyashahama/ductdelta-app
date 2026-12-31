"""Check the native sunlight palette without a simulator or an Android SDK."""
import json
import re
import unittest
from pathlib import Path


NATIVE = Path(__file__).resolve().parents[1]
IOS = NATIVE / "ios/DuctDelta"
ANDROID = NATIVE / "android/app/src/main/java/com/ductdelta/mobile"

# Swift name, Kotlin name and sRGB value from design/17-mobile.md §6 and mobile/src/ui/tokens.ts.
TOKENS = (
    ("ink", "Ink", "101318"),
    ("muted", "Muted", "404957"),
    ("mist", "Mist", "F5F6F8"),
    ("sunken", "Sunken", "E9ECF0"),
    ("cobalt", "Blue", "193FCD"),
    ("sky", "Sky", "E7EEFF"),
    ("onSecondary", "OnSecondary", "173CC9"),
    ("safetySurface", "SafetySurface", "FFF3CD"),
    ("safetyText", "SafetyText", "451A03"),
    ("dangerSurface", "DangerSurface", "FFE8E6"),
    ("danger", "Red", "961D21"),
    ("dangerOnNavy", "DangerOnNavy", "FFACA8"),
    ("navy", "Navy", "121929"),
    ("accentMint", "Mint", "91F5D0"),
    ("meterBlue", "MeterBlue", "97B7FF"),
    ("meterAmber", "MeterAmber", "FFBB61"),
    ("strongBorder", "StrongBorder", "707A8B"),
)


def luminance(rgb):
    def linear(channel):
        c = channel / 255
        return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4

    r, g, b = map(linear, bytes.fromhex(rgb))
    return 0.2126 * r + 0.7152 * g + 0.0722 * b


def contrast(a, b):
    low, high = sorted((luminance(a), luminance(b)))
    return (high + 0.05) / (low + 0.05)


class NativeThemeTests(unittest.TestCase):
    def test_native_colors_and_contrast(self):
        swift = dict(re.findall(r"static let (\w+)\s*=\s*Color\(rgb:\s*0x([0-9a-fA-F]{6})\)",
                                (IOS / "Studio.swift").read_text()))
        kotlin = dict(re.findall(r"val (\w+)\s*=\s*Color\(0xFF([0-9a-fA-F]{6})\)",
                                 (ANDROID / "Studio.kt").read_text()))
        for ios, android, expected in TOKENS:
            with self.subTest(token=ios):
                self.assertEqual(swift.get(ios, "").upper(), expected)
                self.assertEqual(kotlin.get(android, "").upper(), expected)

        android_colors = {ios: kotlin.get(android) for ios, android, _ in TOKENS}
        for platform, palette in (("iOS", swift), ("Android", android_colors)):
            palette["white"] = "FFFFFF"
            for foreground, background in (
                ("ink", "white"), ("ink", "mist"), ("muted", "white"), ("muted", "mist"),
                ("muted", "sunken"), ("white", "cobalt"), ("cobalt", "mist"), ("onSecondary", "sky"),
                ("onSecondary", "white"), ("onSecondary", "mist"), ("ink", "sky"), ("muted", "sky"),
                ("safetyText", "safetySurface"), ("danger", "dangerSurface"), ("white", "danger"), ("danger", "mist"),
                ("dangerOnNavy", "navy"),
                ("meterBlue", "navy"), ("meterAmber", "navy"),
                ("white", "navy"), ("accentMint", "navy"), ("sky", "navy"), ("strongBorder", "white"),
            ):
                with self.subTest(platform=platform, foreground=foreground, background=background):
                    self.assertTrue(palette.get(foreground) and palette.get(background))
                    target = 3 if foreground == "strongBorder" else 7
                    self.assertGreaterEqual(contrast(palette[foreground], palette[background]), target)

    def test_voice_press_leaves_the_label_and_fill_at_full_contrast(self):
        # A black overlay at 8% opacity darkens both colors and drops the
        # secondary label from 7.15:1 to 6.65:1. Keep feedback at the edge.
        surface = (IOS / "VoiceContact.swift").read_text()
        fills = re.findall(r"\bbackgroundColor\s*=\s*(\S+)", surface)
        self.assertEqual(set(fills) - {".clear", "nil"}, set())
        voice = (IOS / "Voice.swift").read_text()
        self.assertIn(".strokeBorder(", voice)
        self.assertIn(".allowsHitTesting(false)", voice)
        self.assertIn("enabled ? fill : .sunken", voice)
        self.assertIn("enabled ? foreground : .muted", voice)

    def test_meter_uses_backspace_for_one_digit_corrections(self):
        swift = (IOS / "Instrument.swift").read_text()
        kotlin = (ANDROID / "Instrument.kt").read_text()
        self.assertIn('Image(systemName: "delete.left")', swift)
        self.assertIn("painterResource(R.drawable.backspace)", kotlin)
        for source in (swift, kotlin):
            self.assertIn("ReadingStrings.delete", source)

    def test_new_job_stays_distinct_from_the_filled_visit_action(self):
        swift = (IOS / "DuctDeltaApp.swift").read_text().split("var tabBar: some View", 1)[1].split("func input(", 1)[0]
        android = (ANDROID / "FieldNavigation.kt").read_text().split("fun FieldModel.FieldTabs(", 1)[1]
        self.assertIn("strokeBorder(Color.cobalt", swift)
        self.assertIn("border(1.5.dp, Blue, rounded)", android)
        self.assertIn(".background(selected ? Color.sky : .white", swift)
        self.assertIn(".background(if (active) Sky else White", android)

    def test_date_dialog_uses_the_workspace_accent(self):
        from xml.etree import ElementTree
        resource = NATIVE / "android/app/src/main/res/values/calendar.xml"
        style = ElementTree.parse(resource).find("style[@name='FieldCalendar']")
        self.assertEqual(style.find("item[@name='android:colorAccent']").text, "#193FCD")

    def test_default_headings_on_secondary_panels(self):
        # Job, visit and handoff panels all use the default kicker on sky.
        for path, default in ((IOS / "Studio.swift", ".onSecondary"), (ANDROID / "Studio.kt", "OnSecondary")):
            with self.subTest(path=path):
                color = re.search(r"\b[Kk]icker\([^)]*color:\s*Color\s*=\s*([.\w]+)", path.read_text())
                self.assertIsNotNone(color)
                self.assertEqual(color.group(1), default)

    def test_field_status_bar_stays_light_and_navigation_defaults_to_light(self):
        # AndroidBars checks actual icon contrast in both themes on Android 15.
        self.assertIn("applyFieldBars()", (ANDROID / "MainActivity.kt").read_text())
        source = (ANDROID / "SystemBars.kt").read_text()
        style = re.search(r"val\s+(\w+)\s*=\s*SystemBarStyle\.light\(", source)
        self.assertIsNotNone(style)
        setup = re.search(r"enableEdgeToEdge\(([^)]*)\)", source)
        self.assertIsNotNone(setup)
        self.assertRegex(setup[1], rf"\bstatusBarStyle\s*=\s*{style[1]}\b")
        self.assertRegex(setup[1], r"\bnavigationBarStyle\s*=\s*navigation\b")
        self.assertRegex(source, rf"SystemBarStyle\.dark\(Navy\.toArgb\(\)\)\s+else\s+{style[1]}\b")

    def test_android_icon_supplies_both_launcher_styles(self):
        from xml.etree import ElementTree
        sources = NATIVE.parent / "mobile/assets"
        resources = NATIVE / "android/app/src/main/res"
        attr = "{http://schemas.android.com/apk/res/android}drawable"
        # Android 8 ignores the monochrome layer. Check the default icon too so
        # the themed mark survives different launcher resource selections.
        icons = list(resources.glob("mipmap-*/app_icon.xml"))
        self.assertIn(resources / "mipmap-anydpi/app_icon.xml", icons)
        for path in icons:
            with self.subTest(folder=path.parent.name):
                icon = ElementTree.parse(path)
                self.assertEqual(icon.find("background").get(attr), "@drawable/android_icon_background")
                self.assertEqual(icon.find("foreground").get(attr), "@drawable/android_icon_foreground")
                self.assertIsNotNone(icon.find("monochrome"))
                self.assertEqual(icon.find("monochrome").get(attr), "@drawable/android_icon_foreground")
        # If the brand changes to a different mask, package that file separately.
        self.assertEqual((sources / "android-icon-monochrome.png").read_bytes(),
                         (sources / "android-icon-foreground.png").read_bytes())

    def test_ios_logo_uses_original_launch_artwork(self):
        asset = IOS / "Assets.xcassets/LaunchMark.imageset"
        images = json.loads((asset / "Contents.json").read_text())["images"]
        self.assertTrue(any((asset / image["filename"]).is_file() for image in images if "filename" in image))
        self.assertRegex((IOS / "DuctDeltaApp.swift").read_text(),
                         r'Image\("LaunchMark"\)\s*\.renderingMode\(\.original\)')


if __name__ == "__main__":
    unittest.main()
