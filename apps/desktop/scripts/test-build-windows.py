"""Regression checks for the locked Tauri NSIS template normalization."""

import runpy
import tempfile
import unittest
from pathlib import Path

normalize = runpy.run_path(str(Path(__file__).with_name("build-windows.py")))[
    "normalize_nsis_resources"
]
ROOT = '    CreateDirectory "$INSTDIR\\backend"\n'
DLLS = '    CreateDirectory "$INSTDIR\\backend\\DLLs"\n'
OTHER = '    CreateDirectory "$INSTDIR\\unrelated"\n'


class ResourceOrdering(unittest.TestCase):
    def setUp(self) -> None:
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.payload = Path(scratch.name)
        (self.payload / "DLLs").mkdir()
        (self.payload / "DLLs/extension.pyd").touch()
        (self.payload / "python.exe").touch()

    def test_reorders_only_resource_directories(self) -> None:
        expected = OTHER + ROOT + DLLS + "    File extension.pyd\n"
        self.assertEqual(normalize(OTHER + DLLS + ROOT + "    File extension.pyd\n", self.payload),
                         expected)
        self.assertEqual(normalize(expected, self.payload), expected)

    def test_rejects_unexpected_resource_blocks(self) -> None:
        for script in (ROOT, ROOT + ROOT + DLLS, ROOT + OTHER + DLLS):
            with self.subTest(script=script), self.assertRaises(ValueError):
                normalize(script, self.payload)


if __name__ == "__main__":
    unittest.main()
