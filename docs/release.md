# Release

Publishing is tag-driven and tokenless.

1. Move the `Unreleased` notes in `CHANGELOG.md` under the new version and bump `version` in `package.json`.
2. Merge to `main` with CI green.
3. Push a `vX.Y.Z` tag.

`publish.yml` publishes to the VS Code Marketplace with `vsce --azure-credential` (Microsoft Entra OIDC) and creates the GitHub release; `publish-openvsx.yml` publishes the same VSIX to Open VSX with trusted publishing. Both run lint, tests and the VSIX content check first.

## One-time setup before the first release

- **Marketplace**: in the repository, create the `marketplace` environment with variables `AZURE_CLIENT_ID` and `AZURE_TENANT_ID`, and add a federated credential for `repo:JuanTorchia/gmm-apache-vscode:environment:marketplace` to the Entra app that has publish rights on the `gmm` publisher (same app as gmm-nginx-vscode and gmm-haproxy-vscode). Run the `Check Marketplace authentication` workflow (manual) to verify it.
- **Open VSX**: register this repository as a trusted publisher for the `gmm` namespace on open-vsx.org.
- **Repository**: make it public (CodeQL and dependency review only run on public repositories; the README images are served from GitHub).
