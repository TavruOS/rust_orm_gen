import hashlib
import importlib.util
import json
from pathlib import Path
import shutil
import tempfile
import unittest
import zipfile

spec = importlib.util.spec_from_file_location("marketplace", Path(__file__).resolve().parents[1] / "scripts/verify-marketplace-packages.py")
marketplace = importlib.util.module_from_spec(spec)
spec.loader.exec_module(marketplace)


class MarketplaceTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        (self.root / "vscode").mkdir()
        (self.root / "dist").mkdir()
        self.manifest = {"name": "rust-orm-designer", "publisher": "TavruOS", "version": "0.5.0"}
        (self.root / "vscode/package.json").write_text(json.dumps(self.manifest))
        for target in marketplace.TARGETS:
            self.package(target)

    def package(self, target, version="0.5.0", platform=None, payload=b"test executable"):
        name = f"rust-orm-designer-0.5.0-{target}.vsix"
        output = self.root / "dist" / name
        with zipfile.ZipFile(output, "w") as z:
            z.writestr("extension/package.json", json.dumps({**self.manifest, "version": version}))
            z.writestr("extension.vsixmanifest", f'<PackageManifest><Metadata><Identity TargetPlatform="{platform or target}"/></Metadata></PackageManifest>')
            binary = "rust_orm_gen.exe" if target.startswith("win32") else "rust_orm_gen"
            z.writestr("extension/bin/" + binary, payload)
        archive = self.root / "dist" / f"rust_orm_gen-0.5.0-{target}.zip"
        with zipfile.ZipFile(archive, "w") as z:
            z.writestr(binary, payload)
            z.writestr("LICENSE", b"MIT")
        (self.root / "dist" / f"SHA256SUMS-{target}.txt").write_text("".join(
            f"{hashlib.sha256(path.read_bytes()).hexdigest()}  {path.name}\n" for path in (archive, output)))

    def test_exact_platform_set_and_metadata_pass(self):
        marketplace.verify("v0.5.0", self.root)

    def test_tag_identity_checksum_and_platform_mismatches_fail(self):
        with self.assertRaises(ValueError):
            marketplace.verify("v0.5.1", self.root)
        self.package("linux-x64", version="0.5.1")
        with self.assertRaises(ValueError):
            marketplace.verify("v0.5.0", self.root)
        self.package("linux-x64", platform="darwin-x64")
        with self.assertRaises(ValueError):
            marketplace.verify("v0.5.0", self.root)
        self.package("linux-x64")
        (self.root / "dist/SHA256SUMS-linux-x64.txt").write_text("0  rust-orm-designer-0.5.0-linux-x64.vsix\n")
        with self.assertRaises(ValueError):
            marketplace.verify("v0.5.0", self.root)

    def test_missing_zip_vsix_or_checksum_manifest_fails(self):
        for name in ("rust_orm_gen-0.5.0-linux-x64.zip", "rust-orm-designer-0.5.0-linux-x64.vsix", "SHA256SUMS-linux-x64.txt"):
            with self.subTest(name=name):
                self.package("linux-x64")
                (self.root / "dist" / name).unlink()
                with self.assertRaisesRegex(ValueError, name.replace(".", r"\.")):
                    marketplace.verify("v0.5.0", self.root)

    def test_corrupt_zip_vsix_or_checksum_manifest_fails(self):
        for name in ("rust_orm_gen-0.5.0-linux-x64.zip", "rust-orm-designer-0.5.0-linux-x64.vsix", "SHA256SUMS-linux-x64.txt"):
            with self.subTest(name=name):
                self.package("linux-x64")
                with (self.root / "dist" / name).open("ab") as output:
                    output.write(b"corrupt")
                with self.assertRaises(ValueError):
                    marketplace.verify("v0.5.0", self.root)

    def test_mismatched_native_payload_fails_even_with_valid_checksums(self):
        archive = self.root / "dist/rust_orm_gen-0.5.0-linux-x64.zip"
        original_hash = hashlib.sha256(archive.read_bytes()).hexdigest()
        with zipfile.ZipFile(archive, "w") as z:
            z.writestr("rust_orm_gen", b"different executable")
            z.writestr("LICENSE", b"MIT")
        checksum = self.root / "dist/SHA256SUMS-linux-x64.txt"
        checksum.write_text(checksum.read_text().replace(original_hash, hashlib.sha256(archive.read_bytes()).hexdigest()))
        with self.assertRaisesRegex(ValueError, "payload mismatch"):
            marketplace.verify("v0.5.0", self.root)

    def test_original_release_uses_its_own_checksums_instead_of_rebuilt_artifacts(self):
        released = self.root / "released"
        shutil.copytree(self.root / "dist", released)
        self.package("linux-x64", payload=b"rebuilt executable")
        self.assertNotEqual((released / "rust_orm_gen-0.5.0-linux-x64.zip").read_bytes(),
                            (self.root / "dist/rust_orm_gen-0.5.0-linux-x64.zip").read_bytes())
        marketplace.verify("v0.5.0", self.root, dist=released)
        # A valid rebuild cannot conceal an incomplete original public release.
        (released / "rust_orm_gen-0.5.0-linux-x64.zip").unlink()
        with self.assertRaises(ValueError):
            marketplace.verify("v0.5.0", self.root, dist=released)
