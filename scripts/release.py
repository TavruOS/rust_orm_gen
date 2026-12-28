#!/usr/bin/env python3
"""Validate release metadata and safely resume an interrupted registry publication."""
import argparse
import hashlib
import io
import json
from pathlib import Path
import re
import sys
import tarfile
import tomllib
from urllib.error import HTTPError
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parent.parent
CRATE = "rust_orm_gen"
SEMVER = re.compile(r"(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?")


def version(root=ROOT):
    package = tomllib.loads((root / "Cargo.toml").read_text())["package"]
    value = package["version"]
    match = SEMVER.fullmatch(value)
    if package["name"] != CRATE or not match:
        raise ValueError("release requires rust_orm_gen with a valid SemVer version")
    if match[4] and any(part.isdigit() and len(part) > 1 and part[0] == "0" for part in match[4].split(".")):
        raise ValueError("numeric prerelease identifiers cannot have leading zeroes")
    return value


def prepare(tag=None, root=ROOT):
    value = version(root)
    if tag is not None and tag != f"v{value}":
        raise ValueError(f"tag must match Cargo.toml exactly: v{value}")
    lines = (root / "CHANGELOG.md").read_text().splitlines()
    try:
        start = lines.index(f"## {value}") + 1
    except ValueError:
        raise ValueError(f"CHANGELOG.md needs a '## {value}' section") from None
    end = next((i for i in range(start, len(lines)) if lines[i].startswith("## ")), len(lines))
    body = "\n".join(lines[start:end]).strip()
    if not body:
        raise ValueError("release notes cannot be empty")
    notes = (
        f"Install from [crates.io](https://crates.io/crates/{CRATE}/{value}):\n\n"
        f"```sh\ncargo install {CRATE} --version {value} --locked\n```\n\n{body}\n"
    )
    return value, notes


def read_url(url):
    request = Request(url, headers={"User-Agent": "rust_orm_gen-release (https://github.com/TavruOS/rust_orm_gen)"})
    with urlopen(request, timeout=30) as response:
        data = response.read(12 * 1024 * 1024 + 1)
    if len(data) > 12 * 1024 * 1024:
        raise ValueError("registry response exceeds the release verification limit")
    return data


def published(value, commit):
    if not SEMVER.fullmatch(value) or not re.fullmatch(r"[0-9a-f]{40}", commit):
        raise ValueError("invalid release version or commit")
    try:
        metadata = json.loads(read_url(f"https://crates.io/api/v1/crates/{CRATE}/{value}"))["version"]
    except HTTPError as error:
        if error.code == 404:
            return False
        raise
    if metadata["num"] != value or metadata["yanked"]:
        raise ValueError("existing registry version is unexpected or yanked")
    archive = read_url(f"https://static.crates.io/crates/{CRATE}/{CRATE}-{value}.crate")
    if hashlib.sha256(archive).hexdigest() != metadata["checksum"]:
        raise ValueError("published archive checksum does not match registry metadata")
    with tarfile.open(fileobj=io.BytesIO(archive)) as package:
        source = json.load(package.extractfile(f"{CRATE}-{value}/.cargo_vcs_info.json"))["git"]
    if source.get("sha1") != commit or source.get("dirty", False):
        raise ValueError("version already published from a different or dirty source commit; refusing to continue")
    return True


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    notes = sub.add_parser("prepare")
    notes.add_argument("--tag")
    notes.add_argument("--notes-file", type=Path, required=True)
    check = sub.add_parser("check-published")
    check.add_argument("--commit", required=True)
    args = parser.parse_args()
    if args.command == "prepare":
        value, body = prepare(args.tag)
        args.notes_file.write_text(body)
        print(f"version={value}\ntag=v{value}\nprerelease={str('-' in value.split('+')[0]).lower()}")
    else:
        print(f"published={str(published(version(), args.commit)).lower()}")


if __name__ == "__main__":
    try:
        main()
    except (ValueError, KeyError, OSError, tarfile.TarError) as error:
        sys.exit(f"Release validation failed: {error}")
