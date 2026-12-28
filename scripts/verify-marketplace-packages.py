#!/usr/bin/env python3
"""Verify release checksums, identity, version and bundled payload before Marketplace upload."""
import hashlib
import json
from pathlib import Path
import sys
import zipfile
import xml.etree.ElementTree as ET

TARGETS = {"linux-x64", "win32-x64", "darwin-x64", "darwin-arm64"}


def verify(tag, root=Path(".")):
    manifest = json.loads((root / "vscode/package.json").read_text())
    if tag != f"v{manifest['version']}" or manifest["publisher"] != "TavruOS" or manifest["name"] != "rust-orm-designer":
        raise ValueError("unexpected release identity")
    expected = {f"rust-orm-designer-{manifest['version']}-{target}.vsix" for target in TARGETS}
    dist = root / "dist"
    if {p.name for p in dist.glob("*.vsix")} != expected:
        raise ValueError("release must include exactly the four supported platform packages")
    for target in TARGETS:
        name = f"rust-orm-designer-{manifest['version']}-{target}.vsix"
        checksums = (dist / f"SHA256SUMS-{target}.txt").read_text().splitlines()
        matches = [line.split()[0] for line in checksums if line.split()[1:] == [name]]
        if len(matches) != 1 or matches[0] != hashlib.sha256((dist / name).read_bytes()).hexdigest():
            raise ValueError(f"release checksum mismatch: {name}")
        with zipfile.ZipFile(dist / name) as z:
            package = json.loads(z.read("extension/package.json"))
            if any(package[key] != manifest[key] for key in ("name", "publisher", "version")):
                raise ValueError(f"VSIX identity mismatch: {name}")
            identity = ET.fromstring(z.read("extension.vsixmanifest")).find(".//{*}Identity")
            if identity is None or identity.get("TargetPlatform") != target:
                raise ValueError(f"VSIX target mismatch: {name}")
            binary = "rust_orm_gen.exe" if target.startswith("win32") else "rust_orm_gen"
            if not z.getinfo(f"extension/bin/{binary}").file_size:
                raise ValueError(f"VSIX lacks its native CLI: {name}")
        print(f"Verified {name}")


if __name__ == "__main__":
    verify(sys.argv[1])
