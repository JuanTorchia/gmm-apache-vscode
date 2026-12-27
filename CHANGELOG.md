# Changelog

All notable changes to this extension are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Fixed

- A backslash followed by spaces or tabs no longer continues the line, as in httpd. A comment ending that way hid the next directive, so conversions dropped a `Require all denied` without a `TODO` and nginx and Caddy served the file. **Format Document** keeps those spaces, since removing them would turn the backslash into a continuation.
- Continued lines are joined without adding a space, as httpd does, so a `<FilesMatch>` pattern split over two lines keeps matching after conversion.
- Highlighting continues after a trailing `\` in directives, `RewriteRule`, strings, section tags and comments, as httpd reads them. The next line was colored as a new directive.
- `\'` inside a single-quoted string no longer ends it, and `\"` or `\'` outside a string no longer starts one.
- Converted nginx and Caddy configs no longer open paths Apache blocks. Access rules are now checked before the target picks a location or route, in the order Apache merges `<Directory>`, `<Files>`, `<Location>` and `<If>`, so a `<FilesMatch>`, another `<Location>` or a `ProxyPass` cannot bypass them.
- `Require ip`, `Require local`, `Require method`, `<RequireAll>`, `<RequireAny>`, `<RequireNone>`, `<Limit>`, `<LimitExcept>`, `AllowMethods`, `Order`/`Allow`/`Deny` with addresses, `<Directory>` below the document root, wildcards in `<Location>`, `Redirect 403` and `RewriteRule [F]`/`[G]` are converted instead of dropped. Sections outside the `<VirtualHost>` in the same file apply to it too.
- A restriction the target cannot express, such as `Require host`, an `<If>` condition or a password file in Caddy, now denies the requests it covers and leaves a `TODO`. Before, only the `TODO` was left and the path was served.
- `ProxyPass /path !` keeps that path away from the upstream.
- Regex deny rules keep working in converted Caddyfiles. Backslashes were written twice, so `<FilesMatch "\.env$">` with `Require all denied` never matched and the file was served.
- `<Files ~ "regex">` and `<Location ~ "regex">` convert as regexes instead of a file or path named `~`, and a `^` in a `<Files ~>` or `<FilesMatch>` pattern matches the start of the file name, so `^\.ht` still protects `.htpasswd`.
- Redirects to nginx with `%{REQUEST_URI}` send the query once, using `return` where possible, and `%1` in a target becomes a named capture of its `RewriteCond` instead of an unrelated `$1`. A `%N` without a matching group is left as a `TODO`.
- Converted redirects keep the request query as Apache does, a 303, 307 or 308 `RewriteRule` only applies to paths that match its pattern, and an absolute target without the `R` flag redirects in Caddy.
- `ProxyPass /api/ http://backend/` removes the prefix in Caddy with `handle_path`. A target with its own path gets a `TODO`.
- Wildcards in `<Files "*.sql">` and `<Files ".ht*">` keep matching after conversion. nginx took `*` literally and served the denied files, and Caddy missed them in subdirectories.
- `ProxyPass /app http://backend` without a trailing slash maps `/app` and `/app/...` and removes the prefix in nginx and Caddy, without catching `/application`. A converted Caddy site with a `ProxyPass` still serves its other files.
- `RewriteCond %{REQUEST_URI}` is tested in nginx against the path alone, so a request with a query no longer changes the result.
- Regexes with lookaround, backreferences or other syntax RE2 rejects become a `TODO` for Caddy instead of a Caddyfile that does not load.
- **Format Document** leaves files that are not Apache configs alone, such as nginx, Dovecot, supervisor or Logstash files, as diagnostics already did.

### Tests

- `npm run converter:validate` serves about 50 access control cases with Apache, nginx and Caddy, and fails when a converted config answers a request Apache rejects.
- `npm run converter:validate` now runs in CI, loads every converted Caddyfile with `caddy validate` instead of `caddy adapt`, and compares live responses of Apache with the converted nginx and Caddy configs for deny, redirect and `ProxyPass` cases.

### Changed

- Document the public quality evidence and stable release policy: changes accumulate on `main`, releases are limited to Mondays and at most one per week, CI, CodeQL, tests, the real-world Apache corpus, and upstream drift checks must pass, and only a disclosed CVE or critical crash may bypass the cadence. No pre-release channel is configured.
- New extension icon, part of the shared GMM icon set.

### Security

- Update transitive `parse5` and `semver` resolutions to versions that address current npm audit advisories.

## [0.3.5] - 2026-12-21

### Fixed

- The extension no longer turns off in Restricted Mode. VS Code disabled it entirely in an untrusted workspace because it did not declare Workspace Trust support, so a repository opened without trusting it lost syntax highlighting, diagnostics, hovers, completion and conversions. The extension runs no programs and opens no connections, so it now declares full support for untrusted workspaces and works the same there.

### Tests

- The manifest declares Workspace Trust support, and a test fails if the extension or its language server starts running programs or opening connections, so that support is reviewed again.

## [0.3.4] - 2026-12-20

### Fixed

- The language server no longer exits when a config references a path the user cannot read, such as the `SSLCertificateKeyFile /etc/ssl/private/ssl-cert-snakeoil.key` in Debian's `default-ssl.conf` or a file under `/etc/letsencrypt/live` when editing over Remote-SSH. Unreadable paths are treated as not found, so diagnostics keep coming for every open file.
- The pre-2.3.2 mod_fcgid directive names that Virtualmin still generates (`FCGIWrapper`, `IPCCommTimeout`, `MaxRequestsPerProcess` and the rest of the mod_fcgid upgrade table) are no longer reported as unknown. A hint names the current `Fcgid*` directive.

## [0.3.3] - 2026-12-20

### Changed

- Shorten the Marketplace and Open VSX display name to "Apache Config" so the listing matches generic searches for Apache better. The description, keywords and extension ID `gmm.gmm-apache-vscode` are unchanged.

## [0.3.2] - 2026-12-19

### Fixed

- `# region` / `# endregion` comment markers now fold. The language server returns them as region folding ranges next to the `<VirtualHost>`-style section ranges and comment runs. Markers nest, and unmatched markers are ignored.

## [0.3.1] - 2026-12-17

### Changed

- Rename the Marketplace and Open VSX listing to "Apache Conf & .htaccess Language Support" and rewrite its description and keywords so the extension is easier to find when searching for Apache, httpd or .htaccess. The extension ID `gmm.gmm-apache-vscode` is unchanged.

## [0.3.0] - 2026-12-13

### Added

- Add the **Apache Config (GMM): Star on GitHub / Report an Issue** command, with links to star the repository, report an issue or open Discussions.
- Occasionally ask for a review or a GitHub star (Rate, Star on GitHub, Later, Don't ask again), at most twice, never in the first session and only after Apache files were validated on several days. Editors other than Microsoft VS Code link to Open VSX reviews. Disable it with `apache.ratingPrompt.enabled`.
- Compare this extension with the other Apache httpd config extensions in the README.

## [0.2.2] - 2026-12-09

### Added

- Add realistic, commented examples for virtual hosts, diagnostics, TLS lint, `.htaccess` conversion and certificate checks, opened and asserted by integration tests.
- Add multichannel installation, compatibility, generated settings, troubleshooting and feature-to-example guidance.
- Add Discussions-based support, contribution guidance and a code of conduct.

## [0.2.1] - 2026-12-09

### Fixed

- Keep certificate diagnostics, hovers and CodeLens working on the Node 22 runtime bundled with the minimum supported VS Code release.
- Refresh the Apache 2.4 directive catalog with `DavLockDBType` and corrected `InputSed`/`OutputSed` contexts.
- Test the minimum and latest supported VS Code releases and a generated Apache configuration larger than 5,000 lines.

## [0.2.0] - 2026-12-07

### Added

- Commands to convert a `.htaccess` file or the selected/all `<VirtualHost>` sections to a side-by-side nginx configuration or Caddyfile, covering redirects, common rewrite conditions and flags, front controllers, errors, headers, expiry, indexes, access denial, basic auth, TLS and reverse proxies.
- Lossless conversion gaps: every directive without an exact target-server mapping is retained as a `TODO` comment with its original source line.
- Docker validation of generated nginx and Caddy configurations across the WordPress, Laravel, Symfony, CodeIgniter and h5bp `.htaccess` corpus.

## [0.1.0] - 2026-12-04

### Added

- `apache` language for `httpd.conf`, `apache2.conf`, `.htaccess`, `*.htaccess`, `*.apacheconf`, `*.vhost` and `.conf` files under `apache2/`, `apache/`, `httpd/` and `conf.modules.d/`, plus content detection for `sites-available/`, `sites-enabled/`, `conf.d/`, `conf-available/` and `vhosts.d/` files, which nginx shares.
- TextMate grammar: directives, sections, server variables, defines, back-references, strings, parameters, rewrite flags, numbers, comments and continuation lines.
- Directive catalog of httpd 2.4 and its official modules (731 directives) generated from httpd.apache.org by `npm run catalog:generate`, with argument counts from the command tables of httpd 2.4.71.
- Language server with diagnostics for directives outside their context (server config, virtual host, directory, `.htaccess`, `<Proxy>`), directives not allowed in `.htaccess` or by the AllowOverride classes in `apache.htaccess.allowOverride`, wrong argument counts and `On`/`Off` values, section syntax, unclosed or mismatched sections, unknown directives (warnings; common third-party modules are recognised), and certificate files that cannot be found (information).
- mod_rewrite help: flag completion and hover, unknown flags, bad argument lines, invalid `R=` codes, patterns that do not compile, `^/` patterns in per-directory context and conditions that no rule follows.
- TLS lint against the Mozilla Server Side TLS guidelines (6.0, `intermediate` or `modern`): `SSLProtocol` evaluated like mod_ssl, weak and out-of-profile ciphers, HSTS, `SSLHonorCipherOrder`, DH parameters, static ticket keys, compression and insecure renegotiation, with quick fixes. Rule IDs are shared with NGINX Config and HAProxy Config.
- Security lint: directory listings, `ServerTokens Full`, `ServerSignature`, `TraceEnable`, `<Directory />` open to everyone, open forward proxies and public `server-status`.
- `# gmm-lint-disable-next-line [ids]` comments to silence any diagnostic on the next line.
- Certificate insights for `SSLCertificateFile`, `SSLCertificateKeyFile`, `SSLCertificateChainFile` and `SSLCACertificateFile`: hover with subject, SANs, issuer, validity, key and chain; expiry, key match (also for keys inside the certificate file), `ServerName`/`ServerAlias` outside the SANs and chain order checks.
- **Open in CertView** CodeLens with the days until expiry when CertView is installed.
- Context-aware completion, hover documentation, outline of virtual hosts and sections, folding, and `Include`/`IncludeOptional` navigation with ServerRoot, wildcard and directory resolution.
- Formatter that only re-indents and never adds or removes lines.
- Snippets for HTTP and HTTPS virtual hosts, HTTPS redirects, reverse proxies, directories and front-controller rewrites.

[Unreleased]: https://github.com/JuanTorchia/gmm-apache-vscode/compare/v0.3.5...HEAD
[0.3.5]: https://github.com/JuanTorchia/gmm-apache-vscode/compare/v0.3.4...v0.3.5
[0.3.4]: https://github.com/JuanTorchia/gmm-apache-vscode/compare/v0.3.3...v0.3.4
[0.3.3]: https://github.com/JuanTorchia/gmm-apache-vscode/compare/v0.3.2...v0.3.3
[0.3.2]: https://github.com/JuanTorchia/gmm-apache-vscode/compare/v0.3.1...v0.3.2
[0.3.1]: https://github.com/JuanTorchia/gmm-apache-vscode/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/JuanTorchia/gmm-apache-vscode/compare/v0.2.2...v0.3.0
[0.2.2]: https://github.com/JuanTorchia/gmm-apache-vscode/compare/v0.2.1...v0.2.2
[0.2.1]: https://github.com/JuanTorchia/gmm-apache-vscode/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/JuanTorchia/gmm-apache-vscode/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/JuanTorchia/gmm-apache-vscode/releases/tag/v0.1.0
