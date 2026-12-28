# Automated releases

`.github/workflows/release.yml` publishes version-tag pushes to crates.io with Trusted Publishing, verifies the published artifact, then creates a GitHub release using the matching section of `CHANGELOG.md`. It does not require a long-lived Cargo token or a repository publishing secret.

## One-time Trusted Publisher registration

A crate owner registers this GitHub publisher in the rust_orm_gen settings on crates.io:

| Setting | Value |
| --- | --- |
| Repository owner | TavruOS |
| Repository name | rust_orm_gen |
| Workflow filename | release.yml |
| Environment name | crates-io |

The workflow filename is only `release.yml`, not its `.github/workflows/` path. The dedicated GitHub environment permits `main` for verification runs and `v*` tags for releases. Tag pushes by authorized repository writers initiate publication; protect release-tag and workflow access according to your maintainer policy.

## Publish a new version

1. Update the version in `Cargo.toml` and refresh the lockfile with Cargo.
2. Add a nonempty `## X.Y.Z` section to `CHANGELOG.md`. This section becomes the GitHub release notes, with a crates.io install command prepended.
3. Commit and push the changes to `main`.
4. Create and push an annotated tag matching the manifest exactly:

```sh
git tag -a vX.Y.Z -m 'rust_orm_gen X.Y.Z'
git push origin vX.Y.Z
```

The workflow requires the tag commit to be an ancestor of `main`. It rejects mismatched tags and missing/empty changelog entries before running the existing PostgreSQL 16/17/18, generated-client, and TLS checks. Packaging is verified in the read-only prepare job before authentication. The OIDC-enabled job uses `cargo publish --no-verify` to avoid rerunning dependency build scripts with publishing permissions.

The publish job requests a short-lived crates.io token using the pinned official rust-lang/crates-io-auth-action. Only that job has OIDC permission; it has read-only repository access. The action revokes its token after the job.

After publication, a read-only job verifies the registry checksum and clean source commit, then installs the exact version from crates.io with an empty Cargo cache and install directory. It checks CLI help/version and argument validation; tests private-CA and default TLS connections; rejects untrusted certificates, incorrect hostnames, and plaintext against a TLS-only PostgreSQL 17 fixture; and compiles and runs a standalone application from the published demo and freshly generated models/CRUD. The application confirms its session uses TLS and exercises identity/default fields, Decimal values, arrays, computed columns, and composite keys. It has no rust_orm_gen dependency.

A separate job has repository write permission solely to create the GitHub release after these checks pass. Prerelease versions produce prerelease GitHub releases. If post-publication checks fail, the immutable crate remains published but GitHub release creation is blocked. Investigate before rerunning; source or package fixes require a new version.

No version bump, tag, or GitHub release is created during ordinary branch CI. Existing v0.4.0 predates this workflow and stays unchanged.

## Verify configuration without publishing

Run the **Release** workflow manually on **main** from Actions, or:

```sh
gh workflow run release.yml --repo TavruOS/rust_orm_gen --ref main
```

This runs tag-independent metadata validation, the full test matrix, package verification, and the OIDC exchange. It never uploads a crate or creates a GitHub release. Its job summary contains the prepared release notes. Trusted Publisher registration must be complete for authentication to succeed.

To repeat only the registry-install, TLS, and generated-application checks for an already published version without publishing anything:

```sh
gh workflow run verify-published.yml --repo TavruOS/rust_orm_gen --ref main \
  -f version=0.4.1 -f source-commit=52215e2b0391bec33385262efb40a1192b20c627
```

The source commit must match the clean commit embedded in that version's registry archive. Locally, the same checks require Cargo, Docker, OpenSSL, and Python 3.11 or newer:

```sh
python3 -B scripts/verify-published.py --version 0.4.1 \
  --commit 52215e2b0391bec33385262efb40a1192b20c627 \
  --work-dir /tmp/orm-published-check
```

The work directory must not exist. The script removes its disposable database on success or failure and retains install/build files for inspection.

## Recover an interrupted release

Rerun the failed workflow. If the crate is already published, the workflow downloads it, verifies its registry checksum, and requires `.cargo_vcs_info.json` to identify the exact clean tag commit before skipping the upload and continuing to GitHub release creation. It refuses a yanked version, checksum mismatch, or different/dirty source commit.

An existing public GitHub release is preserved, including any manually edited notes. An existing draft requires manual review before publication. HTTP errors other than a missing registry version fail the job rather than being treated as permission to publish.

Do not move an already published version tag or attempt to replace an immutable crates.io version. Fix source/package issues in a new version.
