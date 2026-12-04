# Releasing a container image

[Русский](releasing_RU.md) | **English**

The [release-image.yml](../.github/workflows/release-image.yml) workflow publishes
`ghcr.io/<owner>/<repository>:<version>` only when a `v<version>` tag is pushed,
for example `v1.0.0`. A normal push to the main branch triggers neither an image
build nor publication. The first supported platform is `linux/amd64`.

Create the release tag after committing the version and both changelogs and
verifying that exact commit with the manual workflow.

## What is checked

Before the image is built, checks run for types, lint without automatic changes,
server tests with all PostgreSQL suites, client tests, migration failure and
recovery checks, and the full public browser suite. Reports and failure traces are
retained as artifacts for 14 days. The browser gate's coverage is described in
the [development guide](development_EN.md). Load testing and external OAuth/LDAP
providers are tested separately.

Pull requests run the type, lint and client checks, a focused set of server
PostgreSQL and browser regressions, and the application build. The report checks
require named critical tests and validate individual results. The manual and
tagged workflows build container images. Tag pushes control publication.

The tag must exactly match `package.json` and a release heading in both
`CHANGELOG.md` and `CHANGELOG_RU.md`.
Stable `vMAJOR.MINOR.PATCH` versions are supported, without prerelease suffixes.
The image is built locally on the runner, started with a separate temporary
database through its normal entrypoint and checked again after a restart. Checks
cover server readiness, assets, PDF with bundled fonts, a browser with WebSocket
through a TLS proxy, the AI worker with a synthetic provider, and avatar
persistence. The smoke runs at both the root URL and `/retro`. After success,
the tag workflow logs in to GHCR and pushes that same image without rebuilding it.

The workflow publishes only the specific version tag. It pushes only after
GHCR confirms the version is available. If the tag exists or GHCR cannot
confirm availability, the workflow stops. Assign a new version to fix an
already published release. Restrict write access to the package so release
publishers follow the same policy. OCI labels contain the repository, commit
and version.

## One-time GitHub setup

- Enable GitHub Actions in the repository and allow the workflow actions used
  if your organization policy restricts them.
- The workflow requests `packages: write` only for the publication job. It uses
  the standard `GITHUB_TOKEN`; no personal token or separate repository secret
  is required for GHCR. Organization policy must allow package creation and this access.
- New packages are private by default. After the first publication, the package
  owner can change visibility to **Public** in GitHub Packages settings. If the
  package was already created another way, check its repository link and whether
  that repository has Actions access to the package.

These rules are described in the [GHCR documentation](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry)
and the [GitHub Actions guide to publishing images](https://docs.github.com/en/actions/tutorials/publish-packages/publish-docker-images).

## Once the release is approved

Update the version and both changelogs, run checks and commit the changes. Open
**Release container** in Actions, select **Run workflow** and enter the full
commit SHA as `candidate_sha` and the planned version tag as `release_tag`.
Wait for the full check and image smoke jobs to pass. The manual run uploads
reports and skips publication. Verify the presence of [LICENSE](../LICENSE),
third-party notices and the SPDX identifier `AGPL-3.0-only` in package and
image metadata. Set `CANDIDATE_SHA` to the checked commit and push the agreed
tag. This example uses version `1.0.0`.

```sh
git tag v1.0.0 "${CANDIDATE_SHA:?Set the checked commit SHA}"
git push origin v1.0.0
```

Creating a GitHub Release alone does not trigger the workflow: a tag push is
required. Monitor the release checks and publish jobs in Actions. If a check
fails, the image is not published. This workflow does not deploy to a server.
