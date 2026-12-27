"""Check the embedded measurement catalog and permission declarations without a signing key."""
import tempfile
import unittest
import plistlib
from pathlib import Path
from zipfile import ZipFile

from release_assets import verify_android_assets, verify_ios_assets


class ReleaseAssetTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.catalog = (Path(__file__).resolve().parents[1] / "shared/units.json").read_bytes()

        self.explanation = (Path(__file__).resolve().parents[1] / "shared/data-use.txt").read_bytes()
        (self.root / "data-use.txt").write_bytes(self.explanation)

    def test_simulator_archive_is_a_local_preview_with_a_separate_identity(self):
        from release_assets import verify_preview
        name = "com.ductdelta.mobile.nativepreview"
        preview = {
            "CFBundleIdentifier": name,
            "CFBundleURLTypes": [{"CFBundleURLName": name, "CFBundleURLSchemes": ["ductdelta-preview"]}],
            "CFBundleSupportedPlatforms": ["iPhoneSimulator"],
            "DuctDeltaOrigin": "",
        }
        verify_preview(preview)
        for key,value in [
            ("CFBundleIdentifier", "com.ductdelta.mobile"),
            ("CFBundleURLTypes", [{"CFBundleURLName":name, "CFBundleURLSchemes":["ductdelta"]}]),
            ("CFBundleSupportedPlatforms", ["iPhoneOS"]),
            ("DuctDeltaOrigin", "https://field.example.test"),
        ]:
            with self.subTest(key=key), self.assertRaisesRegex(ValueError,key):
                verify_preview({**preview,key:value})

    def test_offline_explanation_is_readable_as_sections_on_both_platforms(self):
        sections = self.explanation.decode().strip().split("\n\n")
        self.assertGreater(len(sections), 1)
        for section in sections:
            heading, body = section.splitlines()
            self.assertTrue(heading.strip() and body.strip())

    def test_data_use_explanation_cannot_be_missing_or_out_of_date(self):
        (self.root / "data-use.txt").unlink()
        info = {"NSCameraUsageDescription":"Labels", "NSMicrophoneUsageDescription":"Notes"}
        (self.root / "units.json").write_bytes(self.catalog)
        source = Path(__file__).resolve().parents[1] / "ios/DuctDelta/PrivacyInfo.xcprivacy"
        (self.root / "PrivacyInfo.xcprivacy").write_bytes(source.read_bytes())
        for data in [None,b"Old notice"]:
            with self.subTest(platform="iPhone",data=data):
                if data:
                    (self.root / "data-use.txt").write_bytes(data)
                with self.assertRaisesRegex(ValueError,"data-use"):
                    verify_ios_assets(self.root,info)
            for bundle,prefix in [(True,"base/assets/"),(False,"assets/")]:
                with self.subTest(bundle=bundle,data=data):
                    file = self.root / ("app.aab" if bundle else "app.apk")
                    with ZipFile(file,"w") as out:
                        out.writestr(prefix + "units.json", self.catalog)
                        if data:
                            out.writestr(prefix + "data-use.txt",data)
                    with ZipFile(file) as archive, self.assertRaisesRegex(ValueError,"data-use"):
                        verify_android_assets(archive,bundle)

    def test_iphone_packages_file_access_reason_and_collection_disclosures(self):
        info = {"NSCameraUsageDescription":"Labels", "NSMicrophoneUsageDescription":"Notes"}
        (self.root / "units.json").write_bytes(self.catalog)
        target = self.root / "PrivacyInfo.xcprivacy"
        with self.assertRaisesRegex(ValueError,"privacy"):
            verify_ios_assets(self.root,info)
        source = Path(__file__).resolve().parents[1] / "ios/DuctDelta/PrivacyInfo.xcprivacy"
        expected = plistlib.loads(source.read_bytes())
        self.assertIs(expected["NSPrivacyTracking"],False)
        self.assertFalse(expected["NSPrivacyTrackingDomains"])
        self.assertEqual(expected["NSPrivacyAccessedAPITypes"],[{
            "NSPrivacyAccessedAPIType":"NSPrivacyAccessedAPICategoryFileTimestamp",
            "NSPrivacyAccessedAPITypeReasons":["C617.1"]
        }])
        categories = expected["NSPrivacyCollectedDataTypes"]
        self.assertTrue({"NSPrivacyCollectedDataTypePhotosorVideos","NSPrivacyCollectedDataTypeAudioData",
                         "NSPrivacyCollectedDataTypeUserID","NSPrivacyCollectedDataTypeEmailAddress"}
                        <= {entry["NSPrivacyCollectedDataType"] for entry in categories})
        for entry in categories:
            self.assertIs(entry["NSPrivacyCollectedDataTypeTracking"],False)
            self.assertIs(entry["NSPrivacyCollectedDataTypeLinked"],True)
            self.assertEqual(entry["NSPrivacyCollectedDataTypePurposes"],["NSPrivacyCollectedDataTypePurposeAppFunctionality"])
        target.write_bytes(plistlib.dumps(expected,fmt=plistlib.FMT_BINARY))
        verify_ios_assets(self.root,info)
        for key,value in (("NSPrivacyTracking",True),("NSPrivacyTrackingDomains",["example.test"]),
                          ("NSPrivacyAccessedAPITypes",[]),("NSPrivacyCollectedDataTypes",[])):
            with self.subTest(key=key), self.assertRaisesRegex(ValueError,"privacy"):
                target.write_bytes(plistlib.dumps({**expected, key:value}))
                verify_ios_assets(self.root,info)
        target.write_bytes(b"not a property list")
        with self.assertRaisesRegex(ValueError,"privacy"):
            verify_ios_assets(self.root,info)

    def test_iphone_uses_the_system_picker_and_only_camera_and_microphone_permissions(self):
        info = {
            "NSCameraUsageDescription": "Photograph labels and work.",
            "NSMicrophoneUsageDescription": "Record a symptom.",
            "NSAppTransportSecurity": {"NSAllowsLocalNetworking": True},
        }
        (self.root / "units.json").write_bytes(self.catalog)
        source = Path(__file__).resolve().parents[1] / "ios/DuctDelta/PrivacyInfo.xcprivacy"
        (self.root / "PrivacyInfo.xcprivacy").write_bytes(source.read_bytes())
        verify_ios_assets(self.root, info)
        for key, value in [
            ("NSCameraUsageDescription", ""),
            ("NSMicrophoneUsageDescription", None),
            ("NSPhotoLibraryUsageDescription", "Library"),
            ("NSLocationWhenInUseUsageDescription", "Maps"),
            ("NSAppTransportSecurity", {"NSAllowsArbitraryLoads": True}),
            ("NSAppTransportSecurity", {"NSExceptionDomains": {"api.example.test": {}}}),
        ]:
            with self.subTest(key=key), self.assertRaises(ValueError):
                verify_ios_assets(self.root, {**info, key: value})
        (self.root / "units.json").write_bytes(b"{}")
        with self.assertRaises(ValueError):
            verify_ios_assets(self.root, info)

    def test_both_android_archives_embed_the_original_catalog(self):
        for bundle, name in [(False, "assets/units.json"), (True, "base/assets/units.json")]:
            for data in [self.catalog, b"{}", None]:
                with self.subTest(bundle=bundle, present=data is not None):
                    file = self.root / ("app.aab" if bundle else "app.apk")
                    with ZipFile(file, "w") as out:
                        out.writestr(name.replace("units.json","data-use.txt"),self.explanation)
                        if data is not None:
                            out.writestr(name, data)
                    with ZipFile(file) as archive:
                        if data == self.catalog:
                            verify_android_assets(archive, bundle)
                        else:
                            with self.assertRaises(ValueError):
                                verify_android_assets(archive, bundle)
