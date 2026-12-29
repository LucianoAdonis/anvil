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

    def test_source_mismatch_stops_packaging(self):
        with tempfile.TemporaryDirectory() as temp, patch.object(dist, "DOCS", Path(temp)):
            root = Path(temp)
            for name in (dist.NOTICE, "windows.csv", "assets.csv", "README.md"):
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


if __name__ == "__main__":
    unittest.main()
