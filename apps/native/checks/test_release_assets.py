"""Check the embedded measurement catalog and permission declarations without a signing key."""
import tempfile
import unittest
from pathlib import Path
from zipfile import ZipFile

from release_assets import verify_android_assets, verify_ios_assets


class ReleaseAssetTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.catalog = (Path(__file__).resolve().parents[1] / "shared/units.json").read_bytes()

    def test_iphone_uses_the_system_picker_and_only_camera_and_microphone_permissions(self):
        info = {
            "NSCameraUsageDescription": "Photograph labels and work.",
            "NSMicrophoneUsageDescription": "Record a symptom.",
            "NSAppTransportSecurity": {"NSAllowsLocalNetworking": True},
        }
        (self.root / "units.json").write_bytes(self.catalog)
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
                        if data is not None:
                            out.writestr(name, data)
                    with ZipFile(file) as archive:
                        if data == self.catalog:
                            verify_android_assets(archive, bundle)
                        else:
                            with self.assertRaises(ValueError):
                                verify_android_assets(archive, bundle)
