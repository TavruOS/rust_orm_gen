# Automated releases

`.github/workflows/release.yml` publishes version-tag pushes to crates.io with Trusted Publishing, then creates a GitHub release using the matching section of `CHANGELOG.md`. It does not require a long-lived Cargo token or a repository publishing secret.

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

The publish job requests a short-lived crates.io token using the pinned official rust-lang/crates-io-auth-action. Only that job has OIDC permission; it has read-only repository access. The action revokes its token after the job. A separate job has repository write permission solely to create the GitHub release after successful registry publication. Prerelease versions produce prerelease GitHub releases.

No version bump, tag, or GitHub release is created during ordinary branch CI. Existing v0.4.0 predates this workflow and stays unchanged.

## Verify configuration without publishing

Run the **Release** workflow manually on **main** from Actions, or:

```sh
gh workflow run release.yml --repo TavruOS/rust_orm_gen --ref main
```

This runs tag-independent metadata validation, the full test matrix, package verification, and the OIDC exchange. It never uploads a crate or creates a GitHub release. Its job summary contains the prepared release notes. Trusted Publisher registration must be complete for authentication to succeed.

## Recover an interrupted release

Rerun the failed workflow. If the crate is already published, the workflow downloads it, verifies its registry checksum, and requires `.cargo_vcs_info.json` to identify the exact clean tag commit before skipping the upload and continuing to GitHub release creation. It refuses a yanked version, checksum mismatch, or different/dirty source commit.

An existing public GitHub release is preserved, including any manually edited notes. An existing draft requires manual review before publication. HTTP errors other than a missing registry version fail the job rather than being treated as permission to publish.

Do not move an already published version tag or attempt to replace an immutable crates.io version. Fix source/package issues in a new version.
