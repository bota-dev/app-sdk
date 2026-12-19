import importlib.util
from pathlib import Path
import subprocess
import unittest
from unittest.mock import patch

module = importlib.util.spec_from_file_location("prepare", Path(__file__).with_name("prepare-beta25-recovery.py"))
prepare = importlib.util.module_from_spec(module)
module.loader.exec_module(prepare)


class RegistryReadTests(unittest.TestCase):
    def test_only_exact_public_404_is_absent(self):
        with patch.object(subprocess, "check_output", return_value=b"404"):
            self.assertIsNone(prepare.download("https://pub.dev/example", optional=True))
            with self.assertRaises(ValueError):
                prepare.download("https://pub.dev/example")
        for status in (b"401", b"403", b"429", b"500"):
            with self.subTest(status=status), patch.object(subprocess, "check_output", return_value=status):
                with self.assertRaises(ValueError):
                    prepare.download("https://pub.dev/example", optional=True)

    def test_archive_ranges_are_complete_and_ordered(self):
        source = b"a" * (2 * 1024 * 1024) + b"b" * 17
        def part(_url, byte_range):
            first, last = byte_range
            return source[first:last + 1]
        with patch.object(prepare, "download", side_effect=part):
            self.assertEqual(prepare.apple_archive("asset", len(source)), source)
        with patch.object(prepare, "download", return_value=b"x"):
            with self.assertRaisesRegex(ValueError, "incomplete"):
                prepare.apple_archive("asset", len(source))
        with self.assertRaisesRegex(ValueError, "SHA-256"):
            prepare.check(b"occupied with different bytes", prepare.digest(source), "public archive")


if __name__ == "__main__":
    unittest.main()
