#!/usr/bin/env python3
"""Verify released native package checksums, identity, version and matching CLI payloads."""
import argparse
import hashlib
import json
from pathlib import Path
import zipfile
import xml.etree.ElementTree as ET

TARGETS = {"linux-x64", "win32-x64", "darwin-x64", "darwin-arm64"}


def verify(tag, root=Path("."), dist=None):
    manifest = json.loads((root / "vscode/package.json").read_text())
    if tag != f"v{manifest['version']}" or manifest["publisher"] != "TavruOS" or manifest["name"] != "rust-orm-designer":
        raise ValueError("unexpected release identity")
    dist = root / "dist" if dist is None else dist
    expected = {f"rust-orm-designer-{manifest['version']}-{target}.vsix" for target in TARGETS}
    archives = {f"rust_orm_gen-{manifest['version']}-{target}.zip" for target in TARGETS}
    checksum_files = {f"SHA256SUMS-{target}.txt" for target in TARGETS}
    actual = ({p.name for p in dist.glob("*.vsix")} | {p.name for p in dist.glob("*.zip")}
              | {p.name for p in dist.glob("SHA256SUMS-*.txt")})
    required = expected | archives | checksum_files
    if actual != required:
        raise ValueError("release must include exactly the four supported platform packages; "
                         f"missing: {', '.join(sorted(required - actual)) or 'none'}; "
                         f"unexpected: {', '.join(sorted(actual - required)) or 'none'}. "
                         "Restore missing files from verified original artifacts without replacing existing release assets.")
    for target in TARGETS:
        name = f"rust-orm-designer-{manifest['version']}-{target}.vsix"
        archive = f"rust_orm_gen-{manifest['version']}-{target}.zip"
        checksums = [line.split() for line in (dist / f"SHA256SUMS-{target}.txt").read_text().splitlines()]
        if len(checksums) != 2 or any(len(line) != 2 for line in checksums) or {line[1] for line in checksums} != {name, archive}:
            raise ValueError(f"invalid release checksum manifest: {target}")
        for checksum, filename in checksums:
            if checksum != hashlib.sha256((dist / filename).read_bytes()).hexdigest():
                raise ValueError(f"release checksum mismatch: {filename}")
        with zipfile.ZipFile(dist / name) as z:
            package = json.loads(z.read("extension/package.json"))
            if any(package[key] != manifest[key] for key in ("name", "publisher", "version")):
                raise ValueError(f"VSIX identity mismatch: {name}")
            identity = ET.fromstring(z.read("extension.vsixmanifest")).find(".//{*}Identity")
            if identity is None or identity.get("TargetPlatform") != target:
                raise ValueError(f"VSIX target mismatch: {name}")
            binary = "rust_orm_gen.exe" if target.startswith("win32") else "rust_orm_gen"
            payload = z.read(f"extension/bin/{binary}")
            if not payload:
                raise ValueError(f"VSIX lacks its native CLI: {name}")
        with zipfile.ZipFile(dist / archive) as z:
            if z.read(binary) != payload or not z.read("LICENSE"):
                raise ValueError(f"CLI archive payload mismatch: {archive}")
        print(f"Verified {name}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("tag")
    parser.add_argument("--dist-dir", type=Path)
    args = parser.parse_args()
    verify(args.tag, dist=args.dist_dir)
