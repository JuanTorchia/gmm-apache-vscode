# Contributing

Thank you for improving Apache Config (GMM). Use [GitHub Discussions](https://github.com/JuanTorchia/gmm-apache-vscode/discussions) for support and design questions, and the structured issue forms for reproducible defects and proposals.

## Development

1. Install Node.js 22 or newer and run `npm ci`, `npm ci --legacy-peer-deps --prefix client`, and `npm ci --legacy-peer-deps --prefix server`.
2. Run `npm run check` before opening a pull request.
3. Add or update a realistic fixture or documented example for behavior changes.
4. Keep the directive catalog and TLS profiles reproducible; update their generators or pinned sources, not generated output by hand.

Pull requests should be focused, explain the user-visible effect, and include tests. By participating, you agree to the [Code of Conduct](CODE_OF_CONDUCT.md).

Stable releases follow the evidence and cadence requirements in [docs/release.md](docs/release.md). A merged contribution remains on `main` and under `Unreleased` until a scheduled stable release.
