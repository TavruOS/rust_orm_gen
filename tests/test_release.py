import hashlib
import importlib.util
import io
import json
from pathlib import Path
import tarfile
import tempfile
import unittest
from unittest.mock import patch
from urllib.error import HTTPError

spec = importlib.util.spec_from_file_location("release", Path(__file__).resolve().parents[1] / "scripts/release.py")
release = importlib.util.module_from_spec(spec)
spec.loader.exec_module(release)
COMMIT = "a" * 40


def fixture_archive(commit=COMMIT, dirty=False):
    output = io.BytesIO()
    with tarfile.open(fileobj=output, mode="w:gz") as archive:
        contents = json.dumps({"git": {"sha1": commit, "dirty": dirty}}).encode()
        member = tarfile.TarInfo("rust_orm_gen-1.2.3/.cargo_vcs_info.json")
        member.size = len(contents)
        archive.addfile(member, io.BytesIO(contents))
    return output.getvalue()


class ReleaseTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.manifest("1.2.3")
        (self.root / "CHANGELOG.md").write_text("# Changes\n\n## 1.2.3\n\nNew CLI and TLS.\n\n## 1.2.2\n\nOld changes.\n")

    def manifest(self, value):
        (self.root / "Cargo.toml").write_text(f'[package]\nname="rust_orm_gen"\nversion="{value}"\n')

    def test_release_notes_select_only_the_requested_version(self):
        value, notes = release.prepare("v1.2.3", self.root)
        self.assertEqual(value, "1.2.3")
        self.assertIn("cargo install rust_orm_gen --version 1.2.3 --locked", notes)
        self.assertIn("New CLI and TLS.", notes)
        self.assertNotIn("Old changes", notes)

    def test_mismatched_tag_and_missing_or_empty_notes_are_rejected(self):
        with self.assertRaises(ValueError):
            release.prepare("v1.2.4", self.root)
        for text in ["## 1.2.2\nold", "## 1.2.3\n\n## 1.2.2\nold"]:
            (self.root / "CHANGELOG.md").write_text(text)
            with self.assertRaises(ValueError):
                release.prepare("v1.2.3", self.root)

    def test_versions_cannot_inject_paths_or_workflow_outputs(self):
        for value in ["1.2.3/evil", "01.2.3", "1.2.3-01", "1.2.3;echo"]:
            self.manifest(value)
            with self.assertRaises(ValueError):
                release.version(self.root)
        self.manifest("1.2.3-rc.1")
        self.assertEqual(release.version(self.root), "1.2.3-rc.1")

    def test_registry_404_is_unpublished_but_other_errors_fail_closed(self):
        for code in [404, 403, 500]:
            with patch.object(release, "read_url", side_effect=HTTPError("registry", code, "failed", {}, None)):
                if code == 404:
                    self.assertFalse(release.published("1.2.3", COMMIT))
                else:
                    with self.assertRaises(HTTPError):
                        release.published("1.2.3", COMMIT)

    def test_retry_requires_checksum_and_exact_clean_source(self):
        for source, dirty, corrupt, accepted in [
            (COMMIT, False, False, True),
            ("b" * 40, False, False, False),
            (COMMIT, True, False, False),
            (COMMIT, False, True, False),
        ]:
            archive = fixture_archive(source, dirty)
            metadata = json.dumps({"version": {"num": "1.2.3", "yanked": False, "checksum": "wrong" if corrupt else hashlib.sha256(archive).hexdigest()}}).encode()
            with patch.object(release, "read_url", side_effect=[metadata, archive]):
                if accepted:
                    self.assertTrue(release.published("1.2.3", COMMIT))
                else:
                    with self.assertRaises(ValueError):
                        release.published("1.2.3", COMMIT)


if __name__ == "__main__":
    unittest.main()
