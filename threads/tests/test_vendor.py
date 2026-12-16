"""The libraries in web/vendor/ match the bytes their authors publish.

web/vendor/SHA256SUMS lists a SHA-256 for every file in the folder except itself and the folder's
.prettierrc, in `sha256sum` format. A formatter run, an edit, or a file added or removed without
updating the list fails here.
"""

import hashlib
import pathlib
import unittest

VENDOR = pathlib.Path(__file__).resolve().parent.parent / 'web' / 'vendor'
UNLISTED = {'SHA256SUMS', '.prettierrc'}


class VendorBytes(unittest.TestCase):
    def test_files_match_the_list(self):
        listed = {}
        for line in (VENDOR / 'SHA256SUMS').read_text().splitlines():
            digest, name = line.split('  ', 1)
            listed[name] = digest
        present = {
            path.relative_to(VENDOR).as_posix(): path
            for path in VENDOR.rglob('*')
            if path.is_file() and path.relative_to(VENDOR).as_posix() not in UNLISTED
        }
        self.assertEqual(sorted(present), sorted(listed))
        for name, path in sorted(present.items()):
            with self.subTest(file=name):
                self.assertEqual(hashlib.sha256(path.read_bytes()).hexdigest(), listed[name])


if __name__ == '__main__':
    unittest.main()
