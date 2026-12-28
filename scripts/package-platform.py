#!/usr/bin/env python3
"""Package and smoke-test a native CLI and its matching platform VSIX."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import tomllib
import zipfile

ROOT = Path(__file__).resolve().parent.parent
PLATFORMS = {"linux-x64": ("linux", "x86_64"), "win32-x64": ("win32", "AMD64"),
             "darwin-x64": ("darwin", "x86_64"), "darwin-arm64": ("darwin", "arm64")}


def main(target):
    import platform
    if target not in PLATFORMS or (os.sys.platform, platform.machine()) != PLATFORMS[target]:
        raise ValueError("package target must match the native build runner")
    version = tomllib.loads((ROOT / "Cargo.toml").read_text())["package"]["version"]
    manifest = json.loads((ROOT / "vscode/package.json").read_text())
    if manifest["version"] != version:
        raise ValueError("crate and extension versions must match")
    executable = "rust_orm_gen.exe" if target.startswith("win32") else "rust_orm_gen"
    binary = ROOT / "target/release" / executable
    assert subprocess.check_output([str(binary), "--version"], text=True).strip() == f"rust_orm_gen {version}"
    assert "rust_orm_gen inspect" in subprocess.check_output([str(binary), "--help"], text=True)
    bundle = ROOT / "vscode/bin"
    bundle.mkdir(exist_ok=False)
    shutil.copy2(binary, bundle / executable)
    dist = ROOT / "dist"
    dist.mkdir(exist_ok=True)
    archive = dist / f"rust_orm_gen-{version}-{target}.zip"
    with zipfile.ZipFile(archive, "w", zipfile.ZIP_DEFLATED) as z:
        z.write(binary, executable)
        z.write(ROOT / "LICENSE", "LICENSE")
    vsix = dist / f"rust-orm-designer-{version}-{target}.vsix"
    subprocess.run(["node", "node_modules/@vscode/vsce/vsce", "package", "--no-dependencies",
                    "--target", target, "--out", str(vsix)], cwd=ROOT / "vscode", check=True)
    with tempfile.TemporaryDirectory() as temp:
        with zipfile.ZipFile(vsix) as z:
            item = z.getinfo(f"extension/bin/{executable}")
            if not target.startswith("win32") and not (item.external_attr >> 16) & 0o111:
                raise ValueError("bundled executable lost its executable permission")
            extracted = Path(temp) / executable
            extracted.write_bytes(z.read(item))
        extracted.chmod(0o755)
        assert subprocess.check_output([str(extracted), "--version"], text=True).strip() == f"rust_orm_gen {version}"
        assert hashlib.sha256(extracted.read_bytes()).digest() == hashlib.sha256(binary.read_bytes()).digest()
    lines = [f"{hashlib.sha256(p.read_bytes()).hexdigest()}  {p.name}" for p in (archive, vsix)]
    (dist / f"SHA256SUMS-{target}.txt").write_text("\n".join(lines) + "\n")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("target", choices=PLATFORMS)
    main(parser.parse_args().target)
