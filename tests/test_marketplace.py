import hashlib
import importlib.util
import json
from pathlib import Path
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

    def package(self, target, version="0.5.0", platform=None):
        name = f"rust-orm-designer-0.5.0-{target}.vsix"
        output = self.root / "dist" / name
        with zipfile.ZipFile(output, "w") as z:
            z.writestr("extension/package.json", json.dumps({**self.manifest, "version": version}))
            z.writestr("extension.vsixmanifest", f'<PackageManifest><Metadata><Identity TargetPlatform="{platform or target}"/></Metadata></PackageManifest>')
            binary = "rust_orm_gen.exe" if target.startswith("win32") else "rust_orm_gen"
            z.writestr("extension/bin/" + binary, b"test executable")
        (self.root / "dist" / f"SHA256SUMS-{target}.txt").write_text(f"{hashlib.sha256(output.read_bytes()).hexdigest()}  {name}\n")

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

    def test_missing_package_fails(self):
        (self.root / "dist/rust-orm-designer-0.5.0-linux-x64.vsix").unlink()
        with self.assertRaises(ValueError):
            marketplace.verify("v0.5.0", self.root)
