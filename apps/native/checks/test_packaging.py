"""Exercise the release guard and check native packaging without either SDK."""
import re
import subprocess
import textwrap
import unittest
from pathlib import Path


NATIVE = Path(__file__).resolve().parents[1]
IOS = (NATIVE / "ios/project.yml").read_text()
ANDROID = (NATIVE / "android/app/build.gradle.kts").read_text()


class PackagingTests(unittest.TestCase):
    def test_iphone_only_at_target_level(self):
        # XcodeGen's iOS target preset overrides the project device family.
        app, tests = IOS.split("\ntargets:\n", 1)[1].split("\n  FieldUITests:", 1)
        self.assertIn('        TARGETED_DEVICE_FAMILY: "1"', app.split("      configs:", 1)[0])
        self.assertIn('      TARGETED_DEVICE_FAMILY: "1"', tests.split("\nschemes:", 1)[0])

    def test_android_packages_geist_license(self):
        license_path = "../../../mobile/assets/fonts/LICENSE.txt"
        license_text = (NATIVE / "android/app" / license_path).read_text()
        self.assertIn("SIL OPEN FONT LICENSE", license_text)
        copy = ANDROID.split(f'from("{license_path}") {{', 1)
        self.assertEqual(len(copy), 2)
        destination = copy[1].split("\n    }", 1)[0]
        self.assertIn('"geist_license.txt"', destination)
        self.assertIn('into("raw")', destination)

    def test_android_defaults_only_before_parsing(self):
        # Gradle providers fall back on null, including a failed toIntOrNull().
        self.assertIn('val buildNumber = providers.environmentVariable("DUCTDELTA_BUILD_NUMBER").orElse("2").get()', ANDROID)
        self.assertRegex(ANDROID, r'versionCode\s*=\s*requireNotNull\(buildNumber\.toIntOrNull\(\)\?\.takeIf')
        self.assertIn("it in 1..2_100_000_000", ANDROID)
        self.assertIn("it.toString() == buildNumber", ANDROID)

    def test_ios_build_number(self):
        self.assertIn("CURRENT_PROJECT_VERSION: $(DUCTDELTA_BUILD_NUMBER:default=2)", IOS)
        self.assertIn("CFBundleVersion: $(CURRENT_PROJECT_VERSION)", IOS)

    def test_ios_store_listing_is_optional_and_numeric(self):
        script = re.search(r"(?m)^        script: \|\n((?:          .*\n)+)", IOS)
        self.assertIsNotNone(script)
        for listing in ("", "1234567890", "0", "001", "+1", "12 3", "123\n", "１２３", "12345678901234567890", "https://invalid.test"):
            with self.subTest(listing=listing):
                env = {"CONFIGURATION": "Release", "DUCTDELTA_ORIGIN": "https://api.example.test",
                       "CURRENT_PROJECT_VERSION": "1", "DUCTDELTA_APP_STORE_ID": listing}
                result = subprocess.run(
                    ["/bin/sh", "-c", textwrap.dedent(script[1])], env=env, text=True, capture_output=True,
                )
                self.assertEqual(result.returncode == 0, listing in ("", "1234567890"), result.stderr)
                if result.returncode != 0:
                    self.assertIn("DUCTDELTA_APP_STORE_ID", result.stderr)

    def test_ios_release_guard(self):
        script = re.search(r"(?m)^        script: \|\n((?:          .*\n)+)", IOS)
        self.assertIsNotNone(script)
        cases = [("2", None, True), ("8712", "8712", True), ("2", "", False), ("2", "8712", False)]
        cases.extend((value, value, False) for value in ("", "0", "-1", "+1", "01", "1.2", "12 ", "abc"))
        for number, override, valid in cases:
            with self.subTest(number=number, override=override):
                env = {"CONFIGURATION": "Release", "DUCTDELTA_ORIGIN": "https://api.example.test",
                       "CURRENT_PROJECT_VERSION": number}
                if override is not None:
                    env["DUCTDELTA_BUILD_NUMBER"] = override
                result = subprocess.run(
                    ["/bin/sh", "-c", textwrap.dedent(script[1])], env=env, text=True, capture_output=True,
                )
                self.assertEqual(result.returncode == 0, valid, result.stderr)
                if not valid:
                    self.assertIn("DUCTDELTA_BUILD_NUMBER", result.stderr)


if __name__ == "__main__":
    unittest.main()
