# Changelog

All notable changes to this extension are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Fixed

- A comment after the opening line of a section, such as `<VirtualHost *:80> # main site`, is no longer an error, as in `httpd -t`. `<IfVersion>`, `<RequireAll>`, `<RequireAny>`, `<RequireNone>` and `<Else>` still report it, because Apache rejects it there.
- A comment after an On/Off directive, such as `KeepAlive On # yes` or `RewriteEngine On # enable`, is no longer an error, nor is one after the flags of a `RewriteRule` or `RewriteCond`. Directives Apache reads differently, such as `EnableSendfile On # yes`, still report it.
- A `>` in the comment of a section, as in `<VirtualHost *:80> # old -> new`, gets a warning that explains the problem: Apache takes the comment as part of the arguments and ignores the section.

## [0.3.7] - 2026-12-31

This off-cycle patch release is permitted by the release policy because it fixes three disclosed CVEs. The release candidate completed CI and CodeQL on Linux, macOS and Windows, root/client/server security audits, 1,000 unit tests, integration tests on the minimum and latest supported VS Code versions, the nginx/Caddy conversion corpus, live Apache response comparisons, the Apache distribution corpus, directive and TLS drift checks, and VSIX content inspection. No required release checks were omitted.

### Security

- Update the bundled `minimatch` from 11.0.10 to 11.0.25 to fix [CVE-2026-162207](https://github.com/advisories/GHSA-p9q2-3w37-w9wr), a superlinear compile-time CPU denial of service. Apache Config 0.3.6 bundles the vulnerable version; 0.3.7 bundles the first patched release in both the extension and language-client lockfiles.
- Update the root build dependency `js-yaml` from 3.15.2 to 3.15.3 to fix [CVE-2026-162278](https://github.com/advisories/GHSA-2xrw-5p2q-h55j), an uncontrolled resource consumption vulnerability.
- Update the development dependency `glob` from 15.0.8 to 15.0.17 to fix [CVE-2026-162268](https://github.com/advisories/GHSA-w4g8-mp59-hhc3), a bypass in ignored-child traversal.

If you deployed a converted config with an HTTPS upstream, PHP or CGI scripts, or more than one `ProxyPass`, convert it again. Earlier versions could send requests in clear text, show source code or use the wrong upstream.

### Fixed

#### Directives outside `<VirtualHost>` in nginx and Caddy conversions

- `Header`, `Redirect`, `ErrorDocument`, `DirectoryIndex`, `ExpiresByType`, `Options -Indexes`, `DocumentRoot`, TLS settings and sections outside the `<VirtualHost>` in the same file are converted with it. Before, they disappeared without a `TODO`. What the `<VirtualHost>` sets itself wins, as in Apache.
- Every other directive outside the `<VirtualHost>` becomes a `TODO` at the top of the converted file. `RewriteRule` is only converted for a `<VirtualHost>` that inherits it through `RewriteOptions`.
- `Header always set` and `Header always unset` are converted like `Header set` and `Header unset`. A header whose value Apache computes, such as `%{...}e`, becomes a `TODO` instead of being sent as written.
- nginx keeps the headers of the site in a `<Location>` or `<Files>` that sets its own.
- `Redirect /old` no longer redirects `/older`.
- `SSLProtocol` no longer produces a Caddyfile that Caddy rejects, and it is converted without a certificate too.

#### Upstreams and scripts in nginx and Caddy conversions

- `ProxyPass` to `https://` keeps TLS in Caddy. Before, Caddy sent these requests over plain HTTP. nginx now also names the upstream in the TLS handshake.
- PHP and CGI scripts are no longer served as text. `SetHandler` or `AddHandler` with `proxy:fcgi://` or `proxy:unix:...|fcgi://` becomes a FastCGI upstream. Scripts with any other handler, or with none in the file, get a 501 answer and a `TODO`. This also covers directory indexes, front controllers and error pages.
- A route that cannot be converted gets a 501 answer and a `TODO` instead of going to another upstream or to the site's files. This covers `ws://`, `balancer://` and Unix socket targets, `ProxyPassMatch`, and `RewriteRule` with `[P]`.
- The upstream receives its own name in `Host`, as in Apache, and the client's only with `ProxyPreserveHost On`. The client's name is sent in `X-Forwarded-Host`.
- `ProxyPass` inside `<Location>` and outside the `<VirtualHost>` in the same file is converted. When two of them cover a path, the one Apache uses wins.
- Headers in a `<Location>` or `<FilesMatch>` no longer make nginx answer proxied requests from the site's files, or fail to start with a duplicate location.
- Caddy routes are case-sensitive, as in Apache. `/ADMIN` could reach the upstream of `/admin` without passing its access rules.
- In Caddy, a `ProxyPass` target with its own path is converted, and `DirectoryIndex` no longer hides the proxied routes.
- `Redirect` does not apply to paths a `ProxyPass` takes, as in Apache.

## [0.3.6] - 2026-12-28

If you deployed an nginx or Caddy config converted with an earlier version, convert it again and compare the access rules. Some conversions served files that Apache blocks.

### Fixed

#### Access rules in nginx and Caddy conversions

- Converted configs no longer open paths Apache blocks. Access rules are checked before the target picks a location or route, in the order Apache merges `<Directory>`, `<Files>`, `<Location>` and `<If>`, so a `<FilesMatch>`, another `<Location>` or a `ProxyPass` cannot bypass them.
- These rules are now converted instead of dropped:
  - `Require ip`, `Require local`, `Require method`, `<RequireAll>`, `<RequireAny>` and `<RequireNone>`
  - `<Limit>`, `<LimitExcept>`, `AllowMethods`, and `Order`/`Allow`/`Deny` with addresses
  - `<Directory>` below the document root and wildcards in `<Location>`
  - `Redirect 403` and `RewriteRule` with `[F]` or `[G]`
- Sections outside the `<VirtualHost>` in the same file apply to it too.
- A restriction the target cannot express, such as `Require host`, an `<If>` condition or a password file in Caddy, now denies the requests it covers and leaves a `TODO`. Before, the path was served.
- Deny rules with wildcards, such as `<Files "*.sql">` and `<Files ".ht*">`, and regex deny rules in Caddy, such as `<FilesMatch "\.env$">`, now match the files they name.
- `<Files ~ "regex">` and `<Location ~ "regex">` convert as regexes instead of a path named `~`. A `^` in a `<Files ~>` or `<FilesMatch>` pattern matches the start of the file name, so `^\.ht` protects `.htpasswd`.

#### Proxies and redirects in conversions

- `ProxyPass /app http://backend` maps `/app` and `/app/...` and removes the prefix, without catching `/application`. `ProxyPass /api/ http://backend/` removes the prefix in Caddy. In Caddy, a target with its own path gets a `TODO`.
- `ProxyPass /path !` keeps that path away from the upstream, and a converted Caddy site with a `ProxyPass` still serves its other files.
- Redirects keep the request query as Apache does, and nginx redirects with `%{REQUEST_URI}` send it only once.
- A `RewriteRule` with status 303, 307 or 308 only applies to paths that match its pattern, and an absolute target without the `R` flag redirects in Caddy.
- `%1` in a redirect target uses the capture from its `RewriteCond` instead of an unrelated `$1`. A `%N` without a matching group becomes a `TODO`.
- `RewriteCond %{REQUEST_URI}` is tested in nginx against the path alone, so a query string no longer changes the result.
- Regexes that Caddy does not support, such as lookaround and backreferences, become a `TODO` instead of a Caddyfile that does not load.

#### Line continuations and highlighting

- A backslash followed by spaces or tabs no longer continues the line, as in httpd. A comment ending that way hid the next directive, so a conversion could drop a `Require all denied` without a `TODO`.
- Continued lines are joined without adding a space, so a `<FilesMatch>` pattern split over two lines keeps matching after conversion.
- Highlighting continues after a trailing `\` in directives, `RewriteRule`, strings, section tags and comments. The next line was colored as a new directive.
- `\'` inside a single-quoted string no longer ends it, and `\"` or `\'` outside a string no longer starts one.

#### Formatting

- **Format Document** leaves files that are not Apache configs alone, such as nginx, Dovecot, supervisor or Logstash files.
- **Format Document** keeps spaces after a trailing backslash, since removing them would turn the backslash into a continuation.

### Changed

- New extension icon, shared with the other GMM extensions.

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

[Unreleased]: https://github.com/JuanTorchia/gmm-apache-vscode/compare/v0.3.7...HEAD
[0.3.7]: https://github.com/JuanTorchia/gmm-apache-vscode/compare/v0.3.6...v0.3.7
[0.3.6]: https://github.com/JuanTorchia/gmm-apache-vscode/compare/v0.3.5...v0.3.6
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
