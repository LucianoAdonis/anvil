"""Offline fixtures for the Windows distribution gate."""

import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import zipfile

import windows_distribution as dist


NSIS = b"__TAURI_BUNDLE_TYPE_VAR_NSS"
MSI = b"__TAURI_BUNDLE_TYPE_VAR_MSI"


class DistributionTests(unittest.TestCase):
    def test_one_slot_can_change_even_with_debug_lookup_strings(self):
        dist.compare_app(b"identical signed app", b"identical signed app")
        for prefix in (b"start", NSIS + MSI):
            dist.compare_app(prefix + NSIS + NSIS, prefix + MSI + NSIS)

    def test_any_additional_change_stops_publication(self):
        for a, b in [(NSIS, MSI + b"x"), (b"x" + NSIS, b"y" + MSI),
                     (NSIS + NSIS, MSI + MSI), (NSIS, b"MSI"), (MSI, NSIS)]:
            with self.assertRaisesRegex(ValueError, "payloads"):
                dist.compare_app(a, b)

    def test_interactive_installers_include_privacy_and_original_license(self):
        config = dist.ROOT / "src-tauri/tauri.windows.conf.json"
        bundle = json.loads(config.read_text())["bundle"]
        notice = (config.parent / bundle["licenseFile"]).resolve()
        self.assertEqual(notice, dist.DOCS / "INSTALLATION.txt")
        # WiX inserts this text into RTF. Keep it ASCII without RTF control characters.
        text = notice.read_text(encoding="ascii")
        self.assertNotRegex(text, r"[{}\\]")
        self.assertTrue(text.endswith((dist.ROOT / "LICENSE").read_text()))
        for required in ("turn them off", "welcome guide", "GitHub", "PRIVACY-AND-SAFETY.md",
                         "Code signing policy", "CODE_SIGNING_POLICY.md"):
            self.assertIn(required, text)

    def test_source_mismatch_stops_packaging(self):
        with tempfile.TemporaryDirectory() as temp, patch.object(dist, "DOCS", Path(temp)):
            root = Path(temp)
            for name in (dist.NOTICE, "windows.csv", "assets.csv", "reviewed-inputs.json", "INSTALLATION.txt", "README.md"):
                (root / name).write_text("fixture")
            (root / "windows-sources.json").write_text(json.dumps({
                "source.zip": {"sha256": dist.digest(b"reviewed")}
            }))
            out = root / "staged"
            (root / "source.zip").write_bytes(b"changed")
            with self.assertRaisesRegex(ValueError, "source.zip"):
                dist.stage(out, root)
            self.assertFalse((out / dist.ARCHIVE).exists())
            (root / "source.zip").write_bytes(b"reviewed")
            dist.stage(out, root)
            with zipfile.ZipFile(out / dist.ARCHIVE) as archive:
                self.assertEqual(archive.read("source.zip"), b"reviewed")
                self.assertEqual(archive.read(dist.NOTICE), b"fixture")
                self.assertEqual(archive.read("reviewed-inputs.json"), b"fixture")
                self.assertEqual(archive.read("INSTALLATION.txt"), b"fixture")


if __name__ == "__main__":
    unittest.main()
