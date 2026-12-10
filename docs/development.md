# Development

## Setup

```bash
npm ci
npm ci --prefix client
npm ci --prefix server
npm run build        # esbuild bundles: client/out/extension.js, server/out/server.js
```

Press F5 in VS Code with the repository open, or package with `npm run package`.

## Checks

| Command | What it does |
| --- | --- |
| `npm run lint` | ESLint (typed rules + security plugin) and `@types/vscode` floor check |
| `npm run compile` | `tsc -b` type check of client and server |
| `npm run test:unit` | Jest: parser, catalog, every rule, providers, formatter safety, real-world configs |
| `npm run test:integration` | VS Code integration tests (`xvfb-run -a` on Linux) |
| `npm run package:check` | Inspects the VSIX against an allowlist and size ceiling |

## Test fixtures

Every file under `test/fixtures/stock`, `test/fixtures/htaccess` and `test/fixtures/kitchen-sink.conf` is accepted by Apache httpd and must stay free of diagnostics (`test/validator/realConfigs.test.ts`; the TLS lint is off there because the distributions' TLS defaults are real findings):

| Fixture | Source | Checked with |
| --- | --- | --- |
| `stock/debian` | `/etc/apache2` of `debian:stable` (apache2 2.4.71, `a2enmod ssl rewrite headers`, `a2ensite default-ssl`) | `apache2ctl -t` |
| `stock/ubuntu` | `/etc/apache2` of `ubuntu:24.04` (apache2 2.4.58, same modules) | `apache2ctl -t` |
| `stock/rhel` | `/etc/httpd` of `rockylinux:9` (httpd 2.4.62, mod_ssl) | `httpd -t` |
| `stock/httpd` | `conf/` of the official `httpd:2.4` image (2.4.71) | `httpd -t` |
| `htaccess/*` | WordPress, Laravel, CodeIgniter 4, Symfony apache-pack, h5bp server-configs-apache | served by `httpd:2.4` with `AllowOverride All`: 200 and nothing in the error log |
| `kitchen-sink.conf` | sections, macros, expressions, proxies, rewrite, continuation lines | `httpd -t` on `httpd:2.4` |

`scripts/check-with-httpd.sh` repeats those checks with Docker. `.htaccess` files are only read when a request reaches their directory, so they are checked by starting httpd and requesting a page; a broken `.htaccess` answers 500 and logs the same message the extension reports.

When you add a rule, add a fixture that exercises the valid side of it too. `test/fixtures/mozilla` holds generator output that must stay clean with the TLS lint on.

## Windows smoke test

`scripts/check-with-httpd.sh` and `npm run converter:validate` need Docker. To repeat the real-httpd fixture checks and the nginx/Caddy validation with native Windows binaries, follow [windows-smoke.md](windows-smoke.md). It records the exact tool versions (Apache Lounge httpd 2.4.72, nginx 1.30.9, Caddy 2.11.9), the Windows quoting and Apache file-discovery differences, and the expected output for each step.

## Directive catalog

`server/src/data/directives.json` is generated, never edited by hand:

```bash
npm run catalog:generate                 # fetch httpd.apache.org and the httpd sources, rewrite the catalog
npm run catalog:generate -- --cache dir  # keep downloaded pages for repeated runs
npm run catalog:check                    # fail if the docs document something new
```

The httpd release whose command tables give the argument counts is pinned in `scripts/generate-catalog.cjs` (`HTTPD_TAG`). The `Directive catalog drift` workflow runs `catalog:check` weekly, together with `tls:check` for the Mozilla TLS profiles (`server/src/data/mozilla-tls.json`, see [tls-lint.md](tls-lint.md)).

## Screenshots

```bash
CERTVIEW_PATH=../certificate-viewer-open-vscode npm run demo:capture   # needs xvfb-run and ImageMagick
npm run demo:gifs
```

`demo:capture` copies `docs/demo` to `<tmp>/demo` (so no personal path appears in the images), opens it in a throwaway VS Code profile and saves frames to `docs/images/frames` (ignored by git); `demo:gifs` crops them into the README images and `docs/images/demo.gif`.
