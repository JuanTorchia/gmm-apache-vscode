# Release policy

Publishing is tag-driven. Improvements accumulate on [`main`](https://github.com/JuanTorchia/gmm-apache-vscode/commits/main) and remain under [`Unreleased`](../CHANGELOG.md#unreleased) until a stable release is prepared. Merging a change does not publish it.

## Stable cadence

- Publish at most one stable version per week, on Monday.
- Before tagging, require successful [CI](../.github/workflows/ci.yml) and [CodeQL](../.github/workflows/codeql.yml) results for the commit that will be tagged. Also require the unit and integration tests, the real-world Apache corpus, `scripts/check-with-httpd.sh`, and a manually triggered [Directive catalog drift](../.github/workflows/catalog-drift.yml) run to pass for that commit.
- Only a fix for a disclosed CVE or a critical crash that prevents normal use may bypass the cadence. Record the reason, affected versions, completed checks, and any omitted checks in `CHANGELOG.md` and the GitHub release notes.
- No pre-release channel is currently configured. The publish workflows react to `v*.*.*` tags and have no pre-release-specific path. If a pre-release channel is added, document its registry locations and promotion criteria here and in the README before using it.

The [CI workflow](../.github/workflows/ci.yml) runs on pull requests and pushes to `main` across Linux, Windows, and macOS. It installs locked dependencies, lints, checks generated settings documentation, type-checks, audits all three npm manifests, runs unit tests, builds, packages, and inspects the VSIX. Linux also runs integration tests on the minimum supported and latest stable VS Code versions. The unit suite includes the [real-world Apache configuration corpus](development.md#test-fixtures).

[CodeQL](../.github/workflows/codeql.yml) analyzes JavaScript and TypeScript on pull requests, pushes to `main`, and a weekly schedule. [Dependency review](../.github/workflows/dependency-review.yml) checks dependency changes in pull requests. The weekly and manually runnable [Directive catalog drift workflow](../.github/workflows/catalog-drift.yml) compares the generated directive catalog with httpd documentation and source, and compares the TLS profiles with the pinned Mozilla guideline.

The [GitHub releases page](https://github.com/JuanTorchia/gmm-apache-vscode/releases) is the public stable history. Contributors follow [CONTRIBUTING.md](../CONTRIBUTING.md), and vulnerability reports use [GitHub private vulnerability reporting](https://github.com/JuanTorchia/gmm-apache-vscode/security/advisories/new) as described in [SECURITY.md](../SECURITY.md).

## Run the checks locally

Use Node.js 24 and the committed lockfiles to run the CI checks locally:

```bash
npm ci
npm ci --legacy-peer-deps --prefix client
npm ci --legacy-peer-deps --prefix server
npm run lint
npm run docs:settings:check
npm run compile
npm audit --audit-level=high
npm audit --audit-level=high --prefix client
npm audit --audit-level=high --prefix server
npm run test:unit
npm run build
VSCODE_VERSION=1.110.0 xvfb-run -a npm run test:integration
VSCODE_VERSION=stable xvfb-run -a npm run test:integration
npx vsce package --no-dependencies
npm run package:check
```

With network access, run the upstream drift checks:

```bash
npm run catalog:check
npm run tls:check
```

With Docker, check the valid fixture corpus against Apache httpd and the distribution packages named by the script:

```bash
scripts/check-with-httpd.sh
```

Before a stable release, trigger the drift workflow on `main` and retain its public run URL. Do not merge another commit between this run and tagging:

```bash
gh workflow run catalog-drift.yml --ref main
gh run list --workflow catalog-drift.yml --branch main --limit 1
```

## Stable release procedure

1. Confirm it is Monday and no stable version has been published that week. For an emergency exception, prepare the required public record before continuing.
2. Move the relevant `Unreleased` notes in `CHANGELOG.md` under the new version and bump `version` in `package.json`. Keep the tag and manifest version identical.
3. Merge the release preparation to `main` only after its pull request checks pass.
4. On the exact `main` commit to tag, run the Apache corpus check, confirm CI and CodeQL succeeded, trigger Directive catalog drift, and confirm both drift checks passed.
5. Push the `vX.Y.Z` tag for that commit. Do not publish from a local machine.

`publish.yml` publishes to the VS Code Marketplace with `vsce --azure-credential` using Microsoft Entra OIDC, then creates the GitHub release from that version's changelog section. `publish-openvsx.yml` publishes the tagged version to Open VSX with trusted publishing. The workflows rebuild, test, package, and inspect the extension before their publishing steps.

## One-time setup before the first release

- **Marketplace**: in the repository, create the `marketplace` environment with variables `AZURE_CLIENT_ID` and `AZURE_TENANT_ID`, and add a federated credential for `repo:JuanTorchia/gmm-apache-vscode:environment:marketplace` to the Entra app that has publish rights on the `gmm` publisher (same app as gmm-nginx-vscode and gmm-haproxy-vscode). Run the `Check Marketplace authentication` workflow (manual) to verify it.
- **Open VSX**: register this repository as a trusted publisher for the `gmm` namespace on open-vsx.org.
- **Repository**: make it public (CodeQL and dependency review only run on public repositories; the README images are served from GitHub).
