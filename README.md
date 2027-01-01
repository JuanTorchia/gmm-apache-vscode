# Apache Config for VS Code

[![Version](https://img.shields.io/visual-studio-marketplace/v/gmm.gmm-apache-vscode?logo=visualstudiocode)](https://marketplace.visualstudio.com/items?itemName=gmm.gmm-apache-vscode)
[![Installs](https://img.shields.io/visual-studio-marketplace/i/gmm.gmm-apache-vscode)](https://marketplace.visualstudio.com/items?itemName=gmm.gmm-apache-vscode)
[![CI](https://github.com/JuanTorchia/gmm-apache-vscode/actions/workflows/ci.yml/badge.svg)](https://github.com/JuanTorchia/gmm-apache-vscode/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![GitHub stars](https://img.shields.io/github/stars/JuanTorchia/gmm-apache-vscode?style=social)](https://github.com/JuanTorchia/gmm-apache-vscode)

**Apache httpd and `.htaccess` support that actually lints.** Catch what `apachectl -t` (or a 500 from a broken `.htaccess`) would tell you — a directive outside its context, the wrong number of arguments, a `RewriteRule` flag that does not exist, an unclosed `<VirtualHost>` — while you type, with the official httpd.apache.org documentation one hover away.

Works in VS Code and every Open VSX editor (VSCodium, Cursor, Windsurf, Gitpod, Eclipse Theia).

Built and maintained by [Juan Torchia](https://github.com/JuanTorchia) as part of [GMM Software Solutions](https://gmmhub.net/products/apache-config-vscode?utm_source=extension-readme&utm_medium=listing&utm_campaign=apache-vscode).

![Tour: diagnostics, hover docs, completion, mod_rewrite flags, formatting, Include navigation and certificates](docs/images/demo.gif)

---

## Install

- [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=gmm.gmm-apache-vscode) — choose **Install** or search for **Apache Config**.
- [Open VSX Registry](https://open-vsx.org/extension/gmm/gmm-apache-vscode) — for VSCodium, Cursor, Windsurf, Gitpod and Eclipse Theia.
- [GMM Hub product page](https://gmmhub.net/products/apache-config-vscode?utm_source=github&utm_medium=readme&utm_campaign=apache-vscode).

Open source on GitHub. If it helps you, [a star](https://github.com/JuanTorchia/gmm-apache-vscode) helps others find it. Bugs and ideas go to [Issues](https://github.com/JuanTorchia/gmm-apache-vscode/issues) or [Discussions](https://github.com/JuanTorchia/gmm-apache-vscode/discussions), also reachable from the Command Palette with **Apache Config (GMM): Star on GitHub / Report an Issue**.

Requires VS Code **1.110.0 or newer** and supports Apache httpd **2.4** configuration. A JetBrains edition is intentionally not published while that product decision remains open.

## Quality evidence and release cadence

Changes accumulate on [`main`](https://github.com/JuanTorchia/gmm-apache-vscode/commits/main) and in the [Unreleased changelog](CHANGELOG.md#unreleased) without publishing a version for every merge. Stable releases are limited to at most one per week, on Mondays. Before a stable tag is created, the candidate commit must have successful [CI](https://github.com/JuanTorchia/gmm-apache-vscode/actions/workflows/ci.yml) and [CodeQL](https://github.com/JuanTorchia/gmm-apache-vscode/actions/workflows/codeql.yml) results, a passing [test suite and real-world Apache corpus](docs/development.md#checks), a passing [Docker corpus check](docs/development.md#test-fixtures), and a successful manual [Directive catalog drift](https://github.com/JuanTorchia/gmm-apache-vscode/actions/workflows/catalog-drift.yml) run.

Only a fix for a disclosed CVE or a critical crash that prevents normal use may bypass that cadence, and the exception must be recorded in the changelog and release notes. A pre-release channel is not configured. See the [release policy](docs/release.md), [test commands](docs/development.md#checks), [releases](https://github.com/JuanTorchia/gmm-apache-vscode/releases), [contribution guide](CONTRIBUTING.md), and [security policy](SECURITY.md) for the records and procedures.

## Feature guide and examples

| Feature | Try it in | Expected result |
| --- | --- | --- |
| Validation, completion, hover, outline and formatting | [`examples/virtual-host/app.conf`](examples/virtual-host/app.conf) | Understands a production-shaped redirect and TLS reverse proxy. |
| Actionable diagnostics | [`examples/diagnostics/broken.conf`](examples/diagnostics/broken.conf) | Reports context, spelling, rewrite flag and unclosed-section errors. |
| Mozilla TLS lint and quick fixes | [`examples/tls/weak-tls.conf`](examples/tls/weak-tls.conf) | Flags obsolete protocols and offers the safe profile replacement. |
| `.htaccess` conversion to nginx or Caddy | [`examples/conversion/.htaccess`](examples/conversion/.htaccess) | Opens each generated configuration beside the Apache source. |
| Certificate checks and CertView | [`examples/certificates/app.conf`](examples/certificates/app.conf) | Shows certificate metadata and a deliberately safe missing-key diagnostic. |

See the [examples guide](examples/README.md). CI opens every documented file with the real extension and asserts each `# EXPECT:` diagnostic.

## Why this extension / How it compares

This one ships a language server with a catalog of **all 731 directives of httpd 2.4 and its official modules** (generated from httpd.apache.org: syntax, default, context, AllowOverride class, module, status), with argument counts taken from httpd's own command tables, and uses it to validate, complete and document your config.

It was checked against the stock configs of **Debian, Ubuntu and Rocky Linux (RHEL)**, the official `httpd` image, and the `.htaccess` files of **WordPress, Laravel, Symfony, CodeIgniter and h5bp** — every one accepted by a real httpd — so that **valid configs produce zero diagnostics**.

Other Apache httpd config extensions on the VS Code Marketplace, as of December 2026 (versions and dates from the Marketplace and GitHub):

| Extension | What it does | Latest release | Open VSX |
| --- | --- | --- | --- |
| **Apache Config** (this one) | Highlighting, snippets, language server: validation, completion, hover docs, outline, formatting, TLS/security lint, certificate checks, nginx/Caddy conversion | 0.3.7, December 2026 | Yes |
| [Apache Conf](https://marketplace.visualstudio.com/items?itemName=mrmlnc.vscode-apache) ([source](https://github.com/mrmlnc/vscode-apache)) | Syntax highlighting for `.conf`, `.htaccess`, `.htgroups` and `.htpasswd` files, ported from ApacheConf.tmLanguage; the most installed Apache config extension | 1.2.0, January 2019 | Yes |
| [Apache Conf Snippets](https://marketplace.visualstudio.com/items?itemName=eiminsasete.apacheconf-snippets) ([source](https://github.com/hrdtbs/vscode-apacheconf-snippets)) | Snippets for common `.htaccess` recipes (redirects, HTTPS, security headers, caching); requires Apache Conf | 1.4.0, July 2024 | No |
| [Htaccess Tester](https://marketplace.visualstudio.com/items?itemName=kevinquillen.htaccess-tester) ([source](https://github.com/kevinquillen/htaccess-tester-vscode)) | Tests `RewriteRule`/`RewriteCond` against a URL offline, with per-rule traces and saved test cases; complements an editor extension | 1.1.0, December 2025 | No |
| Apache Extension Pack | Installs Apache Conf and Apache Conf Snippets together | 0.1.1, July 2020 | No |

Apache Conf and Apache Conf Snippets are the right choice if you only want highlighting or snippets; Htaccess Tester answers "where does this URL go?", which this extension does not, and the two can be installed together.

## Features

### Convert `.htaccess` and VirtualHosts to nginx or Caddy

Run **Apache: Convert .htaccess / VirtualHost to nginx** or **… to Caddyfile** from the Command Palette or editor context menu. The generated document opens beside the Apache source. In a normal config the command converts the `<VirtualHost>` under the cursor, or every VirtualHost when the cursor is outside one, together with the directives outside `<VirtualHost>` that apply to it; a `.htaccess` file is converted as one site.

The converter covers the portable, commonly deployed subset: `Redirect` / `RedirectMatch`; `RewriteRule` with common `RewriteCond` tests and `L`, `R`, `NC`, `QSA`, `NE`; WordPress/Laravel-style front controllers; `ErrorDocument`; response header set/unset; `ExpiresByType`; `DirectoryIndex`; `Options -Indexes`; access rules (`Require`, `Order`/`Allow`/`Deny`, `<Limit>`, `RewriteRule [F]`) by path, address, method and, in nginx, password file; VirtualHost TLS; `ProxyPass` / `ProxyPassReverse` to HTTP and HTTPS upstreams; and PHP-FPM handlers (`SetHandler "proxy:unix:…|fcgi://…"`). Outputs from the bundled WordPress, Laravel, Symfony, CodeIgniter and h5bp corpus are checked with real `nginx -t` and `caddy validate` runs in Docker, and redirect, `ProxyPass` and access control cases are served with Apache, nginx and Caddy to compare the status, `Location` and upstream URI. CI fails when a converted config answers a request Apache rejects, sends it to another upstream or shows the source of a script.

This is a migration starting point, not a promise of identical runtime behaviour. Apache module/section conditions, environment-variable rewrites and uncommon flags need manual design; nginx needs `headers-more` to remove response headers; Caddy cannot reference an Apache password file or choose a response header by its response MIME type, and its RE2 regexes have no lookaround or backreferences. Certificate files, document roots and upstreams are referenced, not copied. Every directive without an exact mapping becomes a `TODO` comment containing the original line—nothing is silently discarded. A restriction that cannot be converted denies the requests it covers until you review its `TODO`. An upstream or script handler that cannot be converted, such as `ws://`, `balancer://` or mod_php, answers 501; so do `.php` and CGI files when the converted file has no handler for them.

See [NGINX Config](https://github.com/JuanTorchia/gmm-nginx-vscode), [Caddyfile](https://github.com/JuanTorchia/gmm-caddy-vscode) and [GMM Software Solutions](https://gmmhub.net/?utm_source=extension-readme&utm_medium=listing&utm_campaign=apache-converter).

### Validation that mirrors `apachectl -t`

![Diagnostics](docs/images/diagnostics.png)

| Check | Severity | Example |
| --- | --- | --- |
| Directive not allowed in this context | Error | `Listen` inside `<VirtualHost>`, `ServerName` inside `<Directory>`, `<Directory>` inside `<Directory>` |
| Directive not allowed in `.htaccess` | Error | `Listen 80` in a `.htaccess` file |
| AllowOverride class not granted | Error | `RewriteEngine On` in `.htaccess` when `apache.htaccess.allowOverride` is `["AuthConfig"]` |
| Invalid number of arguments | Error | `DocumentRoot /a /b`, or `ServerAdmin a@b # comment` (Apache has no trailing comments) |
| `On`/`Off` flags | Error | `KeepAlive maybe` |
| Section written as a directive, or the reverse | Error | `VirtualHost *:80` without `< >` |
| Unclosed or mismatched sections, missing `>`, unterminated quotes | Error | `Expected </VirtualHost> but saw </Directory>` |
| `AllowOverride` outside a plain `<Directory>` | Warning | `AllowOverride None` in `<Location>` |
| Unknown directive | Warning | `ServerSignatur On` |
| Certificate or key file not found | Information | `SSLCertificateFile /etc/ssl/certs/site.pem` — switch off with `apache.validate.missingCertificates` |

Contexts follow the docs: `server config`, `virtual host`, `directory` (`<Directory>`, `<Location>`, `<Files>`, `<If>`, …), `.htaccess` and `<Proxy>`, looking through `<IfModule>`, `<IfDefine>`, `<IfVersion>`, `<Limit>` and `<RequireAll>`. Files meant to be included (`conf-available/*.conf`, snippets) are recognised as fragments: their top level accepts every context. `<Macro>` bodies are skipped.

Directives of common third-party modules (mod_php, mod_wsgi, Passenger, ModSecurity, mod_fcgid, mod_jk, mod_perl, mod_auth_openidc, mod_evasive, …) are never reported, nor is anything inside `<IfModule>` of a module that is not part of httpd. Add your own module's directives to `apache.validate.ignoredDirectives`.

### mod_rewrite help

![RewriteRule flag hover](docs/images/rewrite-flags.png)

- Every `RewriteRule` and `RewriteCond` flag is completed inside `[ ]` and documented on hover.
- Unknown flags, missing brackets, `R=` codes httpd does not know and argument lines that are not `Pattern Substitution [flags]` are errors, exactly as `apachectl -t` reports them.
- Patterns that do not compile (`^(foo`, `*bar`) are errors; PCRE-only syntax is left alone.
- `RewriteRule ^/…` in a `.htaccess` or `<Directory>` never matches (the per-directory path has no leading slash): warning.
- A `RewriteCond` that no `RewriteRule` follows is ignored by Apache: warning.

### TLS lint against the Mozilla guidelines

`SSL*` directives are checked against the [Mozilla Server Side TLS](https://ssl-config.mozilla.org/) profile you pick in `apache.tls.profile` (`intermediate`, the default, or `modern`; guideline 6.0). The same rule IDs run in [NGINX Config](https://github.com/JuanTorchia/gmm-nginx-vscode) and [HAProxy Config](https://github.com/JuanTorchia/gmm-haproxy-vscode).

| Rule | Severity | Example |
| --- | --- | --- |
| `tls-weak-protocol` | Warning | `SSLProtocol all -SSLv3` still enables TLSv1 and TLSv1.1 — quick fix: `-all +TLSv1.2 +TLSv1.3` |
| `tls-protocol-not-in-profile` | Information | `TLSv1.2` under `modern` — same quick fix |
| `tls-weak-cipher` | Warning | RC4, 3DES/DES, EXPORT, NULL, MD5, CBC-SHA1 suites, or `ALL`/`MEDIUM`/`LOW` |
| `tls-cipher-not-in-profile` | Information | `HIGH:!aNULL`, or a TLS 1.3 ciphersuite outside the profile |
| `tls-hsts-missing` | Information | A `<VirtualHost>` with `SSLEngine on` and no `Strict-Transport-Security` |
| `tls-hsts-short-max-age` | Information | `max-age=31536000` — quick fix: `63072000` |
| `tls-prefer-server-ciphers` | Information | `SSLHonorCipherOrder on` — quick fix: `off` |
| `tls-weak-dhparam` | Warning | `SSLOpenSSLConfCmd DHParameters` with fewer than 2048 bits |
| `tls-session-tickets` | Information | `SSLSessionTicketKeyFile` (static key, never rotated) |
| `tls-compression` / `tls-insecure-renegotiation` | Warning | `SSLCompression on`, `SSLInsecureRenegotiation on` |

Configs produced by the Mozilla generator report nothing under their profile. Turn single rules off with `apache.tls.lint.disabledRules`, the whole lint with `apache.tls.lint.enable`, or one line with a comment above it:

```apache
# gmm-lint-disable-next-line tls-weak-protocol
SSLProtocol all -SSLv3 -TLSv1
```

If a diagnostic of any rule is wrong, choose **Report false positive** in its quick fix menu. It opens a GitHub issue form with the rule and the versions filled in; nothing from your file is included.

### Security lint

Conservative checks in the spirit of gixy, written from the httpd docs: each one fires only on what the file says, and stock distribution configs stay silent.

| Rule | Severity | Example |
| --- | --- | --- |
| `sec-options-indexes` | Information | `Options +Indexes` in a virtual host, `<Location>` or `.htaccess` |
| `sec-server-tokens` | Information | `ServerTokens Full` |
| `sec-server-signature` | Information | `ServerSignature EMail`, or `On` together with `ServerTokens Full` |
| `sec-trace-enable` | Information | `TraceEnable On` / `extended` |
| `sec-root-directory-granted` | Warning | `<Directory />` with `Require all granted` |
| `sec-open-proxy` | Warning | `ProxyRequests On` without a `<Proxy>` section that restricts access |
| `sec-status-public` | Warning | `SetHandler server-status` with `Require all granted` |

See [docs/security-lint.md](docs/security-lint.md) for what each rule checks and what it deliberately leaves alone.

### Hover docs from httpd.apache.org

![Hover documentation](docs/images/hover.png)

Syntax, summary, default, contexts, the AllowOverride class (highlighted in `.htaccess` files), module and status, compatibility notes, and the start of the official description with a link to the full page.

### Context-aware completion

![Completion](docs/images/completion.png)

Only the directives valid where the cursor is (server level, `<VirtualHost>`, `<Directory>`, `.htaccess`, …), sections as snippets with their closing tag, `</` to close the open section, `On`/`Off` and other keyword values, `Options`, `AllowOverride` and `Require` keywords, and mod_rewrite flags.

### Navigation and outline

![Include navigation](docs/images/include.png)

- **Follow `Include` / `IncludeOptional`**: Ctrl/Cmd+click opens the file; go to definition on a wildcard or a directory lists every match. Relative paths resolve against the ServerRoot (the folder with `apache2.conf`, `httpd.conf` or `conf/httpd.conf`), and absolute production paths such as `/etc/apache2/sites-enabled/*.conf` are also looked up inside your workspace.
- **Outline** and breadcrumbs for every section, with each virtual host named by its `ServerName` and showing aliases, DocumentRoot and TLS.
- **Folding** for sections and comment runs.

### A formatter that never deletes lines

![Formatting](docs/images/formatting.png)

**Format Document** only re-indents by section depth and trims trailing whitespace. It never joins, splits, adds or removes lines, never touches the text of comments or continuation lines, and running it twice changes nothing. It is tested for exactly that on every fixture, including 330+ stock config files.

### Certificate details and checks

![Certificate hover](docs/images/certificate-hover.png)

Hover the file of `SSLCertificateFile`, `SSLCertificateChainFile` or `SSLCACertificateFile` to see the subject, SANs, issuer, validity with the days left, key type and chain, with an **Open in CertView** link. Hover `SSLCertificateKeyFile` to see the key type and whether it matches the certificate — never its content.

| Check | Severity |
| --- | --- |
| `cert-expired` — the certificate (or one in its chain) has expired | Warning |
| `cert-expiring` — it expires within `apache.certificates.expiryWarningDays` (30) | Warning |
| `cert-key-mismatch` — `SSLCertificateKeyFile` (or a key inside the certificate file) does not belong to the certificate | Error |
| `cert-key-unverifiable` — the key is encrypted | Information |
| `cert-name-mismatch` — a `ServerName` or `ServerAlias` is not in the certificate's SANs | Warning |
| `cert-chain-order` / `cert-chain-incomplete` — the chain (certificate file plus `SSLCertificateChainFile`) is not leaf-first, or the intermediate is missing | Information |

Only files inside your workspace are read (production paths are mapped into it, like includes). To read files elsewhere on this machine, turn on `apache.certificates.allowOutsideWorkspace`. Everything uses Node's built-in `crypto`.

### Open certificates in CertView

![Open in CertView](docs/images/certview-lens.png)

With the free [CertView](https://marketplace.visualstudio.com/items?itemName=gmm.certview) extension installed, an **Open in CertView** CodeLens (with the days until expiry) appears above `SSLCertificateFile`, `SSLCertificateChainFile` and `SSLCACertificateFile`. One click shows the subject, SANs, validity, chain and lint findings of the certificate Apache will serve.

![CertView](docs/images/certview.png)

### Syntax highlighting and snippets

![Syntax highlighting](docs/images/highlighting.png)

TextMate grammar for directives, sections, `%{SERVER_VARS}`, `${DEFINES}`, back-references, strings, `key=value` parameters, rewrite flags, numbers, comments and continuation lines. Snippets: `vhost-http`, `vhost-https` (Mozilla intermediate with HSTS), `vhost-redirect-https`, `reverse-proxy`, `directory`, `rewrite-front-controller`.

## File detection

The `apache` language is used for `httpd.conf`, `apache2.conf`, `httpd*.conf`, `.htaccess` and `*.htaccess`, `*.apacheconf`, `*.vhost`, and `.conf` files under `apache2/`, `apache/`, `httpd/` and `conf.modules.d/`. Files in folders that nginx and other servers share — `sites-available/`, `sites-enabled/`, `conf.d/`, `conf-available/`, `vhosts.d/` — switch to Apache when their content has Apache sections or directives (also when another extension opened them as nginx), so both extensions can be installed side by side. For other names, pick **Apache** in the language picker or add a `files.associations` entry:

```json
"files.associations": { "*.vhost.tmpl": "apache" }
```

## Settings

<!-- settings:start -->
| Setting | Default | Description |
| --- | --- | --- |
| `apache.validate.enable` | `true` | Enable live validation diagnostics in Apache config and `.htaccess` files. |
| `apache.validate.unknownDirectives` | `true` | Warn about directives that are not part of the official Apache httpd documentation. Directives of common third-party modules (mod_php, mod_wsgi, Passenger, ModSecurity, mod_fcgid, mod_jk, mod_perl, …) and anything inside `<IfModule>` of a third-party module are never reported. |
| `apache.validate.ignoredDirectives` | `[]` | Directive names that are never reported as unknown, for example directives of a module you compiled in. |
| `apache.validate.missingCertificates` | `true` | Report `SSLCertificateFile`, `SSLCertificateKeyFile` and related files that cannot be found next to the config or in the workspace (production paths such as `/etc/ssl/certs/site.pem` are also searched inside the workspace). Information only — turn it off when certificates exist only on the server. |
| `apache.htaccess.allowOverride` | `["All"]` | The `AllowOverride` classes your server grants to `.htaccess` files. Directives that need another class are reported as errors (Apache answers 500 for such a file). `All` (the default) or `None` turns the check off. |
| `apache.tls.lint.enable` | `true` | Check `SSL*` directives against the [Mozilla Server Side TLS guidelines](https://ssl-config.mozilla.org/) (guideline 6.0): deprecated protocols, weak ciphers, HSTS, cipher order, DH parameters, compression, renegotiation and session ticket keys. |
| `apache.tls.profile` | `"intermediate"` | Mozilla profile used by the TLS lint. |
| `apache.tls.lint.disabledRules` | `[]` | TLS lint rules that are never reported. To silence one line instead, add `# gmm-lint-disable-next-line <rule>` above it. |
| `apache.security.lint.enable` | `true` | Report common Apache security misconfigurations: directory listings, version disclosure, TRACE, `<Directory />` open to everyone, open forward proxies and public `server-status` ([rules](https://github.com/JuanTorchia/gmm-apache-vscode/blob/main/docs/security-lint.md)). |
| `apache.security.lint.disabledRules` | `[]` | Security lint rules that are never reported. To silence one line instead, add `# gmm-lint-disable-next-line <rule>` above it. |
| `apache.certificates.diagnostics` | `true` | Inspect the certificates and keys that `SSLCertificateFile`, `SSLCertificateKeyFile` and `SSLCertificateChainFile` point to: expired or expiring certificates, a key that does not match, `ServerName`/`ServerAlias` entries outside the certificate's SANs, and chains that are out of order or lack the intermediate. Only files inside the workspace are read, and private keys are never shown. |
| `apache.certificates.expiryWarningDays` | `30` | Warn when a certificate expires within this many days. |
| `apache.certificates.allowOutsideWorkspace` | `false` | Also read certificate and key files outside the workspace folders (for example `/etc/letsencrypt/live/…` on this machine) for hovers and diagnostics. Off by default: such files are skipped silently. |
| `apache.completion.enable` | `true` | Enable context-aware completion of Apache directives, sections, values and mod_rewrite flags. |
| `apache.certView.codeLens` | `true` | Show an **Open in CertView** CodeLens above `SSLCertificateFile` and related directives when the [CertView](https://marketplace.visualstudio.com/items?itemName=gmm.certview) extension is installed. |
| `apache.ratingPrompt.enabled` | `true` | Occasionally ask for a review or a GitHub star, at most twice and only after the extension has validated Apache files on several days. Nothing is sent anywhere; links open in your browser only when you click them. |
| `apache.trace.server` | `"off"` | Controls LSP message tracing. Set to `messages` or `verbose` to debug language server communication. |
<!-- settings:end -->

This table is generated from [`package.json`](package.json); `npm run docs:settings:check` prevents documentation drift.

## FAQ and troubleshooting

### Why is a `.conf` file not detected as Apache?

Generic `conf.d` and `sites-available` folders are shared by several servers. The extension switches them when Apache sections/directives are recognizable; otherwise choose **Apache** in the language picker or add a `files.associations` entry.

### Why does a valid third-party directive look unknown?

Common third-party modules are already exempt. Add site-specific or custom module directives to `apache.validate.ignoredDirectives`, and include the module/version in a catalog issue if it is broadly useful.

### A certificate or Include path cannot be found

Open the workspace root that mirrors the production `ServerRoot`. Absolute production paths are mapped inside the workspace. External certificate reads remain disabled unless you explicitly enable `apache.certificates.allowOutsideWorkspace`.

### A conversion contains TODO comments

The converter preserves every unsupported directive as a `TODO` instead of guessing. Treat output as a migration starting point, review runtime semantics, then validate it with real nginx/Caddy tooling.

### Diagnostics or completion did not refresh

Run **Developer: Reload Window**, confirm validation/completion settings, and temporarily set `apache.trace.server` to `messages` or `verbose`. Remove secrets and production paths before sharing logs in [Discussions](https://github.com/JuanTorchia/gmm-apache-vscode/discussions).

## Privacy

No telemetry, no network access. The only exception is opening a GitHub or review page in your browser when you click one of those links (an occasional, dismissible prompt asks after several days of use; turn it off with `apache.ratingPrompt.enabled`) or choose **Report false positive**. The address of that report holds only the rule ID, the extension version and the Apache httpd version the rules target. The extension reads the Apache files you open and the certificate, key, DH parameter and included files they reference inside your workspace (outside it only if you opt in). Private keys are only checked against their certificate; their content is never shown or sent anywhere.

## Development

```bash
npm ci && npm ci --prefix client && npm ci --prefix server
npm run build
npm test                         # unit + integration (integration needs a display, e.g. xvfb-run)
npm run catalog:generate         # refresh the directive catalog from httpd.apache.org
npm run tls:generate             # refresh the Mozilla TLS profiles (pinned guideline)
npm run converter:validate       # nginx -t + caddy validate for the .htaccess corpus, and live comparison with httpd (Docker)
scripts/check-with-httpd.sh      # check the valid fixtures against real httpd builds (Docker)
```

See [docs/development.md](docs/development.md), [docs/architecture.md](docs/architecture.md), [docs/tls-lint.md](docs/tls-lint.md), [docs/security-lint.md](docs/security-lint.md) and [docs/certificates.md](docs/certificates.md).

See [CONTRIBUTING](CONTRIBUTING.md), the [Code of Conduct](CODE_OF_CONDUCT.md), [Security Policy](SECURITY.md), [Support guide](SUPPORT.md), and [changelog](CHANGELOG.md). Questions belong in [GitHub Discussions](https://github.com/JuanTorchia/gmm-apache-vscode/discussions).

Need help with this in your team's workflow? [See how to work with GMM](https://gmmhub.net/work-with-gmm?utm_source=extension-readme&utm_medium=listing&utm_campaign=listing-links-202611&utm_content=apache-vscode-work).

## License

[MIT](LICENSE)
